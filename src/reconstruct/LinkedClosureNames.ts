import type {Chunk, Expression, FunctionDeclaration, TableField} from '../ast/Ast.js';
import {analyzeBindings,type Reference} from '../analysis/Bindings.js';
import {Opcode} from '../decode/Opcode.js';
import type {BytecodeModule,Prototype} from '../decode/Prototype.js';
import {isValidIdentifier} from './Naming.js';

/** Reclaim a suffixed lexical function name only from its linked prototype,
 * and only if every occurrence still resolves to the same declaration. */
export function restoreLinkedClosureNames(ast:Chunk,module:BytecodeModule):Chunk {
  if(module.prototypes.some(p=>p.locals.some(l=>!isValidIdentifier(l.name))))return ast;
  const sites=new Map<number,Map<number,Prototype>>();
  function childOf(decl:FunctionDeclaration):Prototype|undefined{
    const site=decl.creationSite;
    if(!site)return;
    let map=sites.get(site.ownerProtoId);
    if(!map){
      map=new Map();
      const p=module.prototypes[site.ownerProtoId];
      if(!p)return;
      for(const i of p.instructions){
        const k=i.opcode===Opcode.DUPCLOSURE?p.constants[i.d]:undefined;
        const id=i.opcode===Opcode.NEWCLOSURE?p.childProtoIds[i.d]:k?.kind==='closure'?k.protoId:undefined;
        if(id!==undefined&&module.prototypes[id])map.set(i.pc,module.prototypes[id]!);
      }
      sites.set(site.ownerProtoId,map);
    }
    return map.get(site.pc);
  }
  // A field can supply the exact same native prototype label as a lexical
  // declaration. Do not turn a materialized export or record expression into
  // an asserted source-local name when its true authored binding is absent.
  const publishedValues=new Set<Expression>();
  const ungroup=(value:Expression):Expression=>{
    while(value.kind==='paren')value=value.expression;
    return value;
  };
  const pending:unknown[]=[ast.body];
  let possible=false,budget=50000;
  while(pending.length&&budget-->0){
    const value=pending.pop();
    if(!value||typeof value!=='object')continue;
    const n=value as FunctionDeclaration;
    if(n.kind==='function-decl'&&n.local&&/\d$/.test(n.name)&&n.creationSite)possible=true;
    const current=value as {kind?:string;fields?:TableField[];values?:Expression[];targets?:Expression[]};
    if(current.kind==='table'){
      for(const f of current.fields??[])if(f.key||f.name!==undefined)publishedValues.add(ungroup(f.value));
    }
    if(current.kind==='assign'&&current.values?.length===current.targets?.length){
      for(let i=0;i<current.values!.length;i++){
        const target=current.targets![i]!;
        if(target.kind==='property'||target.kind==='index')publishedValues.add(ungroup(current.values![i]!));
      }
    }
    for(const child of Object.values(value))pending.push(child);
  }
  if(!possible||pending.length)return ast;
  const baseline=analyzeBindings(ast.body);
  if(baseline.bindings.length>1500)return ast;
  const key=(ref:Reference):object=>ref.declarationRoot?ref.statement:ref.node;
  let attempts=24;
  for(const binding of baseline.bindings){
    const decl=binding.declaration;
    if(decl.kind!=='function-decl'||!decl.local||binding.declarationIndex!==undefined||binding.scope===decl.body||binding.reads.some(ref=>publishedValues.has(ref.node)))continue;
    const proto=childOf(decl), name=proto?.debugName;
    if(!name||!proto?.lineInfo||proto.locals.length||!isValidIdentifier(name)||
       !binding.name.startsWith(name)||!(/^(?:[2-9]\d*|1\d+)$/.test(binding.name.slice(name.length))))continue;
    if(--attempts<0)break;
    const write=(next:string)=>{
      decl.name=next;
      for(const ref of [...binding.reads,...binding.writes]){
        if(ref.declarationRoot&&ref.statement.kind==='function-decl'){
          const split=ref.statement.name.search(/[.:]/);
          ref.statement.name=next+(split<0?'':ref.statement.name.slice(split));
        }else ref.node.name=next;
      }
    };
    write(name);
    const now=analyzeBindings(ast.body);
    const equivalent=now.globals.size===baseline.globals.size&&[...baseline.globals].every(g=>now.globals.has(g))&&now.bindings.length===baseline.bindings.length&&baseline.bindings.every((a,i)=>{
      const b=now.bindings[i]!;
      return a.declaration===b.declaration&&a.scope===b.scope&&a.declarationIndex===b.declarationIndex&&a.captured===b.captured&&
        a.reads.length===b.reads.length&&a.writes.length===b.writes.length&&
        a.reads.every((ref,j)=>key(ref)===key(b.reads[j]!))&&a.writes.every((ref,j)=>key(ref)===key(b.writes[j]!));
    });
    if(!equivalent)write(binding.name);
  }
  return ast;
}
