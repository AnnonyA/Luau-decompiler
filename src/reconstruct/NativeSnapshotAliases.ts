import {analyzeBindings,replaceReferences,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {Opcode} from "../decode/Opcode.js";
import type {BytecodeModule,Prototype} from "../decode/Prototype.js";

/** Reuse the same immutable lexical value in a call/return instead of a
 * bytecode-only MOVE snapshot. A captured/written source, native REF
 * snapshot, authored debug local, or a different scope is not an alias. */
export function recoverNativeSnapshotAliases(ast:Chunk,module:BytecodeModule):Chunk{
  function round(input:Chunk):Chunk{
    const {bindings,globals}=analyzeBindings(input.body),refs=new Map<Expression,LexicalBinding|null>();
    const names=new Map<string,number>();
    for(const b of bindings){
      names.set(b.name,(names.get(b.name)??0)+1);
      for(const r of b.reads)refs.set(r.node,refs.has(r.node)&&refs.get(r.node)!==b?null:b);
    }
    const cache=new WeakMap<Prototype,ReturnType<typeof load>>();
    function load(p:Prototype){
      const raw=normalizationSource(p);
      if(!raw.lineInfo||raw.instructions.length>30_000)return;
      const op=new Map(raw.instructions.map(i=>[i.pc,i]));
      const real=new Map(p.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
      return (pc:number)=>op.get(real.get(pc)??pc);
    }
    const replacements=new Map<object,object>(),remove=new Set<Statement>();
    function call(row:Statement){
      const v=row.kind==="expression-stmt"?row.expression:
        (row.kind==="local"||row.kind==="assign"||row.kind==="return")&&row.values.length===1?row.values[0]:undefined;
      return v?.kind==="call"||v?.kind==="method-call"?v:undefined;
    }
    for(const alias of bindings){
      const q=alias.declaration,r=alias.reads[0];
      if(remove.size>=100||alias.captured||alias.writes.length||alias.reads.length!==1||
         !r||r.scope!==alias.scope||r.declarationRoot||q.kind!=="local"||q.names.length!==1||
         q.values.length!==1||q.types?.some(Boolean)||q.debugDeclaration||q.definition?.debugName||
         !q.definition||"refCopy" in q.definition||"preserveRefSnapshot" in q.definition)continue;
      const input=q.values[0]!,source=input.kind==="identifier"?refs.get(input):undefined;
      if(!source||source===alias||source.scope!==alias.scope||source.captured||source.writes.length||
         names.get(source.name)!==1||globals.has(source.name))continue;
      const body=alias.scope.statements,a=body.indexOf(q),b=body.indexOf(r.statement);
      if(a<0||b<=a||b-a>18)continue;
      const sink=call(r.statement);
      if(!(sink&&(sink.args.includes(r.node)||sink.kind==="call"&&sink.callee===r.node))&&
         !(r.statement.kind==="return"&&r.statement.values.includes(r.node)))continue;
      const p=module.prototypes[q.definition.prototypeId];
      if(!p)continue;
      if(!cache.has(p))cache.set(p,load(p));
      const op=cache.get(p)?.(q.definition.pc);
      if(op?.opcode!==Opcode.MOVE||op.a!==q.definition.register||op.a===op.b)continue;
      if(source.declaration.kind==="local"&&source.declaration.definition&&
         source.declaration.definition.prototypeId===p.id&&source.declaration.definition.register!==op.b)continue;
      remove.add(q);replacements.set(r.node,ident(source.name));
    }
    if(!remove.size)return input;
    const first=rewriteBlocks(input.body,b=>{
      const rows=b.statements.filter(r=>!remove.has(r));
      return rows.length===b.statements.length?b:{...b,statements:rows};
    });
    return replaceReferences({...input,body:first},replacements);
  }
  const first=round(ast);
  return first===ast?ast:round(first);
}
