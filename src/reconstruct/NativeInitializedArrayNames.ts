import {analyzeBindings,type Reference} from "../analysis/Bindings.js";
import type {Chunk, Expression, GenericForStatement} from "../ast/Ast.js";
import {Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";
import {isValidIdentifier} from "./Naming.js";

/** A list constructor can acquire its local name after SETLIST, where the
 * allocation PC by itself is outside the native debug range. Require one
 * private straight-line initializer in the exact slot before using its label. */
export function restoreNativeInitializedArrayNames(ast:Chunk,normal:BytecodeModule,raw:BytecodeModule,iteratorInputsOnly=false):Chunk {
  const p=raw.prototypes[raw.mainProtoId],n=normal.prototypes[raw.mainProtoId];
  if(!p?.lineInfo||!n||!p.locals.length||!p.instructions.some(i=>i.opcode===Opcode.SETLIST))return ast;
  const baseline=analyzeBindings(ast.body);
  const iteratorInputs = new Set<Expression>();
  const localCallees = new Set(iteratorInputsOnly ? baseline.bindings.flatMap(binding => binding.reads.map(read => read.node)) : []);
  const namesUsedInTypes=new Set<string>(), pending:unknown[]=[ast.body];
  let budget=60000;
  while(pending.length&&budget-->0){
    const value=pending.pop();
    if(!value||typeof value!=="object")continue;
    if (iteratorInputsOnly && (value as {kind?:string}).kind === "generic-for") {
      for (const [position,input] of (value as GenericForStatement).iterators.entries()) {
        // Explicit iterator state is distinct from an inlined helper's
        // argument masquerading as a local in a bare `for ... in array`.
        // Leave the latter available for authored call-boundary recovery.
        if (position>0 && input.kind === "identifier") iteratorInputs.add(input);
        // The unshadowed standard iterator consumes exactly this source input.
        if (input.kind === "call" && input.args.length === 1 && input.callee.kind === "identifier" &&
            (input.callee.name === "pairs" || input.callee.name === "ipairs") &&
            !localCallees.has(input.callee) && !baseline.globalWrites.has(input.callee.name))
          iteratorInputs.add(input.args[0]!);
      }
    }
    for(const [k,v] of Object.entries(value)){
      if(["types","paramTypes","returnType","genericParams","varargType"].includes(k)){
        for(const t of Array.isArray(v)?v:[v])if(typeof t==="string")
          for(const word of t.match(/[A-Za-z_]\w*/g)??[])namesUsedInTypes.add(word);
      }else pending.push(v);
    }
  }
  if(pending.length)return ast;
  const key=(r:Reference)=>r.declarationRoot?r.statement:r.node;
  const equivalent=()=>{
    const a=analyzeBindings(ast.body);
    return a.globals.size===baseline.globals.size&&[...baseline.globals].every(x=>a.globals.has(x))&&
      a.globalWrites.size===baseline.globalWrites.size&&[...baseline.globalWrites].every(x=>a.globalWrites.has(x))&&
      a.bindings.length===baseline.bindings.length&&baseline.bindings.every((b,i)=>{
        const x=a.bindings[i]!;
        return x.declaration===b.declaration&&x.declarationIndex===b.declarationIndex&&x.scope===b.scope&&
          x.captured===b.captured&&x.writes.length===b.writes.length&&x.reads.length===b.reads.length&&
          b.writes.every((r,j)=>key(r)===key(x.writes[j]!))&&b.reads.every((r,j)=>key(r)===key(x.reads[j]!));
      });
  };
  const released=new Set<string>();
  for(const b of baseline.bindings){
    const decl=b.declaration;
    if(b.scope!==ast.body||decl.kind!=="local"||decl.names.length!==1||decl.values.length!==1||
      decl.definition?.debugName||decl.debugDeclaration||decl.slotDefinitions||
      b.writes.length||b.reads.length===0||b.reads.some(r=>r.declarationRoot)||
      (iteratorInputsOnly&&!b.reads.some(r=>iteratorInputs.has(r.node))))continue;
    const t=decl.values[0];
    if(t?.kind!=="table"||!t.nativeTableSite||t.nativeTableSite.ownerProtoId!==p.id||
      t.fields.length===0||t.fields.length>128||t.fields.some(f=>f.key||f.name))continue;
    const site=t.nativeTableSite, allocAt=n.instructions.find(i=>i.pc===site.pc);
    const allocPc=allocAt?.originalPc??allocAt?.pc??site.pc;
    const cursor=p.instructions.findIndex(i=>i.pc===allocPc), alloc=p.instructions[cursor];
    if(alloc?.opcode!==Opcode.NEWTABLE||alloc.a!==site.register)continue;
    const reg=alloc.a, code=p.instructions;
    let pos=cursor+1, store, emitted=0;
    for(;pos<Math.min(code.length,cursor+192);pos++){
      const i=code[pos]!;
      if(i.opcode===Opcode.SETLIST&&i.a===reg){
        // Luau emits long constructors in batches. Prove contiguous slots
        // in the same allocation, before either a read or a debug binding.
        if(i.b!==reg+1||i.aux!==emitted+1)break;
        if(i.c===0){
          if(emitted===0)store=i;
          break;
        }
        if(i.c===1||emitted+i.c-1>t.fields.length)break;
        emitted+=i.c-1;
        if(emitted===t.fields.length){store=i;break;}
        continue;
      }
      if(i.defs.includes(reg)||i.uses.includes(reg)||i.jumpTarget!==undefined||i.opcode===Opcode.RETURN)break;
    }
    if(!store||code.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>alloc.pc&&i.jumpTarget<=store.pc))continue;
    if(store.c===0){
      const producer=code[pos-1], last=t.fields.at(-1)?.value;
      if((producer?.opcode!==Opcode.CALL&&producer?.opcode!==Opcode.CALLFB)||producer.c!==0||
        producer.a!==reg+t.fields.length||
        (last?.kind!=="call"&&last?.kind!=="method-call"&&last?.kind!=="vararg"))continue;
    }
    const label=p.locals.filter(l=>l.register===reg&&l.startPc===store!.pc+store!.width&&l.endPc>l.startPc);
    if(label.length!==1||
      p.locals.some(l=>l.register===reg&&l.startPc<label[0]!.startPc&&l.endPc>alloc.pc))continue;
    const name=label[0]!.name;
    if(name===b.name||!isValidIdentifier(name)||namesUsedInTypes.has(name)||namesUsedInTypes.has(b.name)||
      baseline.globals.has(name)||baseline.globals.has(b.name))continue;
    const write=(value:string)=>{
      decl.names[0]=value;
      for(const r of b.reads)r.node.name=value;
    };
    write(name);
    if(!equivalent())write(b.name);
    else released.add(b.name);
  }
  // Revisit a formal suffixed to avoid the now corrected synthetic name.
  // The declaration and every reference must still resolve to the same slot.
  if(released.size)for(const b of baseline.bindings){
    const f=b.declaration, slot=b.declarationIndex;
    if((f.kind!=="function-decl"&&f.kind!=="function-expr")||!f.creationSite||b.scope!==f.body||
      slot===undefined||b.reads.some(r=>r.declarationRoot)||b.writes.some(r=>r.declarationRoot))continue;
    const offset=Number(f.kind==="function-decl"&&f.name.includes(":"));
    if(slot<0||slot>=f.params.length||f.params[slot]!==b.name)continue;
    const owner=raw.prototypes[f.creationSite.ownerProtoId];
    const normalized=normal.prototypes[f.creationSite.ownerProtoId]?.instructions.find(i=>i.pc===f.creationSite!.pc);
    const ins=normalized&&owner?.instructions.find(i=>i.pc===(normalized.originalPc??normalized.pc));
    const constant=ins?.opcode===Opcode.DUPCLOSURE?owner?.constants[ins.d]:undefined;
    const id=constant?.kind==="closure"?constant.protoId:ins?.opcode===Opcode.NEWCLOSURE?owner?.childProtoIds[ins.d]:undefined;
    const child=id===undefined?undefined:raw.prototypes[id];
    if(!child||child.numParams!==f.params.length+offset||child.isVararg!==f.isVararg)continue;
    const first=child.instructions[0],entry=first?.opcode===Opcode.PREPVARARGS?first.pc+first.width:0;
    const actual=child.locals.filter(l=>l.register===slot+offset&&l.startPc<=entry&&l.endPc>entry);
    if(actual.length!==1)continue;
    const label=actual[0]!.name;
    const suffix=b.name.startsWith(label)?b.name.slice(label.length):"";
    if(!released.has(label)||!isValidIdentifier(label)||!/^([2-9]|[1-9][0-9]+)$/.test(suffix)||
      namesUsedInTypes.has(label)||namesUsedInTypes.has(b.name)||baseline.globals.has(label))continue;
    const write=(name:string)=>{
      f.params[slot]=name;
      for(const r of [...b.reads,...b.writes])r.node.name=name;
    };
    write(label);
    if(!equivalent())write(b.name);
  }
  return ast;
}
