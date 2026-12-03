import { analyzeBindings, type LexicalBinding } from "../analysis/Bindings.js";
import { block, lit, type Chunk, type Expression, type LocalDeclaration } from "../ast/Ast.js";
import { rewriteBlocks } from "../ast/AstWalk.js";
import { Opcode } from "../decode/Opcode.js";
import { lineAt, type BytecodeModule } from "../decode/Prototype.js";

type Call=Extract<Expression,{kind:"call"}>;
const setup=new Set([Opcode.GETUPVAL,Opcode.GETGLOBAL,Opcode.GETIMPORT,Opcode.GETTABLEKS,Opcode.MOVE,
  Opcode.LOADN,Opcode.LOADK,Opcode.LOADNIL,Opcode.LOADB,Opcode.CALL,Opcode.CALLFB]);

/** The optimizing compiler may unroll a short callback's loop while leaving
 * both copies mapped to the same source call sites. Printing them as separate
 * statements changes what a callee observes through debug.traceback. Recover
 * a loop only when the complete native lane, source lines, and private scratch
 * lifetimes prove the same effect packet repeats. */
export function recoverNativeRepeatedCallSites(ast:Chunk, normalized:BytecodeModule, raw:BytecodeModule):Chunk {
  const candidates=new Map<number,{heads:number[];effects:number[];debugName?:string}>();
  for(const p of raw.prototypes){
    if(!p.lineInfo||p.numParams!==0||p.isVararg||p.instructions.length<9||p.instructions.length>96)continue;
    const ret=p.instructions.at(-1);
    if(ret?.opcode!==Opcode.RETURN||ret.b!==1)continue;
    const packet=p.instructions.slice(0,-1);
    if(packet.length%2!==0||packet.some(i=>!setup.has(i.opcode)||i.jumpTarget!==undefined))continue;
    const width=packet.length/2, left=packet.slice(0,width);
    const lines=left.map(i=>lineAt(p,i.pc));
    if(lines.some(l=>l===undefined||l<=0)||new Set(lines).size<2||
      !left.every((a,i)=>{const b=packet[i+width]!;
        return a.rawWord===b.rawWord&&(a.opcode===Opcode.CALLFB||a.aux===b.aux)&&
          lines[i]===lineAt(p,b.pc);}))continue;
    // Each repeat must compute the complete input pack from scratch. A
    // hidden loop-carried register would not survive this source rewrite.
    const initialized=new Set<number>();
    let independent=true;
    for(const i of left){
      if(i.uses.some(r=>!initialized.has(r))){independent=false;break;}
      for(const r of i.defs)initialized.add(r);
    }
    if(!independent)continue;
    const last=left.at(-1)!, head=left.filter(i=>i.call?.resultCount===1);
    if(last.call?.resultCount!==0||last.call.argumentCount!==1||head.length!==1||
      head[0]!.pc>=last.pc||last.a===head[0]!.a)continue;
    const secondHead=packet[left.indexOf(head[0]!)+width]!;
    const split=packet[width]!.pc;
    let debugName: string | undefined;
    if (p.locals.length) {
      const [firstLocal, secondLocal] = p.locals;
      // With debug locals, both copies must bind exactly the same named
      // private result, with disjoint lifetimes ending at their lane boundary.
      if (p.locals.length!==2||!firstLocal||!secondLocal||firstLocal.name!==secondLocal.name||
        firstLocal.register!==head[0]!.a||secondLocal.register!==secondHead.a||
        firstLocal.startPc!==left[left.indexOf(head[0]!)+1]?.pc||
        secondLocal.startPc!==packet[left.indexOf(head[0]!)+width+1]?.pc||
        firstLocal.endPc!==split||secondLocal.endPc!==ret.pc)continue;
      debugName=firstLocal.name;
    }
    candidates.set(p.id,{heads:[head[0]!.pc,secondHead.pc],
      effects:[last.pc,packet.at(-1)!.pc],debugName});
  }
  if(!candidates.size)return ast;
  const {bindings,globals}=analyzeBindings(ast.body);
  const names=new Set([...globals,...bindings.map(b=>b.name)]);
  const reads=new Map<Expression,LexicalBinding|null>(),declared=new Map<object,LexicalBinding>();
  for(const b of bindings){
    if(b.declaration.kind==="local"&&b.declaration.names.length===1)declared.set(b.declaration,b);
    for(const r of b.reads){
      const before=reads.get(r.node);
      reads.set(r.node,before===undefined||before===b?b:null);
    }
  }
  const rawAt=(call:Call)=>{
    const ev=call.evaluation;
    if(!ev)return;
    const op=normalized.prototypes[ev.ownerProtoId]?.instructions.find(i=>i.pc===ev.pc);
    return op?.originalPc??op?.pc;
  };
  const from=(decl:LocalDeclaration)=>{
    if(decl.names.length!==1||decl.values.length!==1||decl.debugDeclaration||
      decl.types?.some(Boolean))return;
    const binding=declared.get(decl);
    const call=decl.values[0];
    if(call?.kind==="call"&&binding&&!binding.captured&&!binding.writes.length&&binding.reads.length===1)
      return {call,binding};
  };
  const same=(a:unknown,b:unknown, x:LexicalBinding,y:LexicalBinding,budget:{n:number}):boolean=>{
    if(--budget.n<0)return false;
    if(a===null||b===null||typeof a!=="object"||typeof b!=="object")return Object.is(a,b);
    if(Array.isArray(a)||Array.isArray(b))
      return Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>same(v,b[i],x,y,budget));
    const l=a as Record<string,unknown>,r=b as Record<string,unknown>;
    if(l.kind!==r.kind||l.kind==="function-expr"||l.kind==="function-decl")return false;
    if(l.kind==="identifier"){
      const left=reads.get(a as Expression),right=reads.get(b as Expression);
      if(left===null||right===null)return false;
      if(left===x)return right===y;
      if(left||right)return left===right;
      return l.name===r.name;
    }
    const properties=new Set([...Object.keys(l),...Object.keys(r)]);
    properties.delete("evaluation");
    return [...properties].every(k=>same(l[k],r[k],x,y,budget));
  };
  let serial=0;
  const body=rewriteBlocks(ast.body,b=>{
    if(b.statements.length!==4)return b;
    const [a,first,c,second]=b.statements;
    if(a?.kind!=="local"||c?.kind!=="local"||first?.kind!=="expression-stmt"||second?.kind!=="expression-stmt"||
      first.expression.kind!=="call"||second.expression.kind!=="call")return b;
    const l=from(a),r=from(c);
    if(!l||!r||l.binding.scope!==b||r.binding.scope!==b||l.binding.reads[0]?.statement!==first||
      r.binding.reads[0]?.statement!==second||first.expression.args[0]!==l.binding.reads[0]?.node||
      second.expression.args[0]!==r.binding.reads[0]?.node)return b;
    const id=l.call.evaluation?.ownerProtoId;
    if(id===undefined||[r.call,first.expression,second.expression].some(call=>call.evaluation?.ownerProtoId!==id))return b;
    const candidate=candidates.get(id);
    if(!candidate||a.definition?.debugName!==candidate.debugName||c.definition?.debugName!==candidate.debugName||
      (candidate.debugName!==undefined&&(a.names[0]!==candidate.debugName||c.names[0]!==candidate.debugName))||
      rawAt(l.call)!==candidate.heads[0]||rawAt(r.call)!==candidate.heads[1]||
      rawAt(first.expression)!==candidate.effects[0]||rawAt(second.expression)!==candidate.effects[1]||
      !same(l.call,r.call,l.binding,r.binding,{n:256})||
      !same(first.expression,second.expression,l.binding,r.binding,{n:256}))return b;
    const p=raw.prototypes[id];
    if(!p||p.maxStackSize>80)return b;
    let name="iteration";
    while(names.has(name))name="iteration"+(++serial+1);
    names.add(name);
    return {...b,statements:[{kind:"numeric-for",name,start:lit(1),stop:lit(2),body:block([a,first])}]};
  });
  return body===ast.body?ast:{...ast,body};
}
