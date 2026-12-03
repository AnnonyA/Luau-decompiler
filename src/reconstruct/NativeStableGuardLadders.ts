import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {type Block,type Chunk,type Expression,type IfStatement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";

const firstInner=(node:IfStatement):IfStatement|undefined=>{
  const inner=node.consequent.statements[0];
  return node.consequent.statements.length===1&&inner?.kind==="if"?inner:undefined;
};
const member=(body:Block)=>{
  const d=body.statements[0];
  if(body.statements.length===1&&d?.kind==="function-decl"&&!d.local&&d.creationSite&&d.name.includes("."))return d;
};
const assignment=(body:Block|undefined)=>{
  const s=body?.statements[0];
  if(body?.statements.length===1&&s?.kind==="assign"&&s.targets.length===1&&s.values.length===1&&
    s.targets[0]?.kind==="property"&&s.targets[0].object.kind==="identifier"&&s.values[0]?.kind==="identifier")return s;
};

/** A duplicated suffix can render one pair of stable flags as a nested
 * ladder that repeats the same member closure declarations. Collapse only
 * when duplicate arms have identical native creation sites and the two
 * tests are reads of immutable, private lexical slots. No case body moves
 * across another effect or acquires a different capture scope. */
export function recoverNativeStableGuardLadders(ast:Chunk,normal:BytecodeModule,raw:BytecodeModule):Chunk{
  const exactCandidates=new Set<IfStatement>();
  rewriteBlocks(ast.body,b=>{
    for(const s of b.statements){
      if(s.kind!=="if"||s.test.kind!=="identifier"||s.branches.length!==2||!assignment(s.alternate))continue;
      const inner=firstInner(s);
      if(inner?.test.kind==="identifier"&&inner.branches.length===2&&assignment(inner.alternate)&&
        member(inner.consequent)&&s.branches.every(a=>member(a.body))&&inner.branches.every(a=>member(a.body)))exactCandidates.add(s);
    }
    return b;
  });
  if(!exactCandidates.size)return ast;

  const {bindings}=analyzeBindings(ast.body);
  const names=new Map<Expression,LexicalBinding|null>();
  for(const b of bindings){
    for(const {node} of [...b.reads,...b.writes]){
      const prev=names.get(node);
      names.set(node,prev===undefined||prev===b?b:null);
    }
  }
  const stable=(e:Expression)=>{
    if(e.kind!=="identifier")return;
    const binding=names.get(e);
    if(binding?.declaration.kind==="local"&&binding.declaration.names.length===1&&
      binding.writes.length===0&&!binding.captured)return binding;
  };
  function same(a:unknown,b:unknown,fuel:{left:number}):boolean {
    if(--fuel.left<0)return false;
    if(a===b)return true;
    if(a===null||b===null||typeof a!=="object"||typeof b!=="object")return Object.is(a,b);
    if(Array.isArray(a)||Array.isArray(b))
      return Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((n,i)=>same(n,b[i],fuel));
    const l=a as Record<string,unknown>,r=b as typeof l;
    const keys=Object.keys(l);
    return keys.length===Object.keys(r).length&&keys.every(k=>Object.hasOwn(r,k)&&same(l[k],r[k],fuel));
  }
  const b=rewriteBlocks(ast.body,body=>{
    let any=false;
    const statements=body.statements.map(s=>{
      if(s.kind!=="if"||!exactCandidates.has(s))return s;
      const inner=firstInner(s);
      if(!inner||!s.alternate||!inner.alternate)return s;
      const a=stable(s.test),b=stable(inner.test);
      if(!a||!b||a===b||stable(s.branches[0]!.test)!==a||stable(s.branches[1]!.test)!==b||
        stable(inner.branches[0]!.test)!==a||stable(inner.branches[1]!.test)!==b)return s;
      const primary=member(inner.consequent),first=member(s.branches[0]!.body),second=member(s.branches[1]!.body);
      const fallback=assignment(s.alternate), fallbackTo=fallback?.targets[0];
      if(!primary||!first||!second||fallbackTo?.kind!=="property"||fallbackTo.object.kind!=="identifier"||
        primary.name!==first.name||primary.name!==second.name||primary.name!==fallbackTo.object.name+"."+fallbackTo.name)return s;
      const id=primary.creationSite!.ownerProtoId, rawProto=raw.prototypes[id],normalized=normal.prototypes[id];
      if(!rawProto||!normalized)return s;
      const sites=new Set<number>();
      for(const fn of [primary,first,second]){
        const site=fn.creationSite!;
        if(site.ownerProtoId!==id)return s;
        const step=normalized.instructions.find(i=>i.pc===site.pc);
        const origin=step?.originalPc??step?.pc;
        const op=rawProto.instructions.find(i=>i.pc===origin);
        if(!op||(op.opcode!==Opcode.NEWCLOSURE&&op.opcode!==Opcode.DUPCLOSURE))return s;
        sites.add(op.pc);
      }
      if(sites.size!==3||!same(s.branches[0]!.body,inner.branches[0]!.body,{left:1800})||
        !same(s.branches[1]!.body,inner.branches[1]!.body,{left:1800})||
        !same(s.alternate,inner.alternate,{left:1800}))return s;
      any=true;
      return {...s,test:{kind:"binary" as const,op:"and" as const,left:s.test,right:inner.test},
        consequent:inner.consequent};
    });
    return any?{...body,statements}:body;
  });
  return b===ast.body?ast:{...ast,body:b};
}
