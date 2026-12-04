import {analyzeBindings,type Reference} from "../analysis/Bindings.js";
import type {Chunk} from "../ast/Ast.js";
import {CaptureType,Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";
import {isValidIdentifier} from "./Naming.js";

/** An empty table declared alongside an initialized table is allocated
 * earlier than the common debug scope. Adopt its label only when its own
 * exact allocation is followed by that native parallel initializer. Never
 * move the allocation, reads, fields, or source binding. */
export function restoreNativeEmptyTableLabels(ast:Chunk,normal:BytecodeModule,raw:BytecodeModule):Chunk {
  if(!raw.prototypes.some(p=>p.lineInfo&&p.locals.length&&p.instructions.length<=2048&&
     p.instructions.some((i,at)=>i.opcode===Opcode.NEWTABLE&&i.b===0&&i.aux===0&&
       p.instructions[at+1]?.opcode===Opcode.NEWTABLE&&p.instructions[at+1]?.a===i.a+1)))return ast;
  const before=analyzeBindings(ast.body);
  if(before.bindings.length>1500)return ast;
  const types=new Set<string>(), todo:unknown[]=[ast.body];
  let work=80_000;
  while(todo.length&&work-->0){
    const v=todo.pop();
    if(!v||typeof v!=="object")continue;
    for(const [k,n] of Object.entries(v)){
      if(["types","paramTypes","returnType","genericParams","varargType"].includes(k)){
        for(const t of Array.isArray(n)?n:[n])if(typeof t==="string")
          for(const name of t.match(/[A-Za-z_]\w*/g)??[])types.add(name);
      }else todo.push(n);
    }
  }
  if(todo.length)return ast;
  const occurrence=(r:Reference)=>r.declarationRoot?r.statement:r.node;
  function equalBindings(){
    const after=analyzeBindings(ast.body);
    return after.globals.size===before.globals.size&&[...before.globals].every(x=>after.globals.has(x))&&
      after.globalWrites.size===before.globalWrites.size&&[...before.globalWrites].every(x=>after.globalWrites.has(x))&&
      after.bindings.length===before.bindings.length&&before.bindings.every((b,i)=>{
        const a=after.bindings[i]!;
        return a.declaration===b.declaration&&a.declarationIndex===b.declarationIndex&&a.scope===b.scope&&
          a.captured===b.captured&&a.reads.length===b.reads.length&&a.writes.length===b.writes.length&&
          b.reads.every((r,j)=>occurrence(r)===occurrence(a.reads[j]!))&&
          b.writes.every((r,j)=>occurrence(r)===occurrence(a.writes[j]!));
      });
  }
  for(const b of before.bindings){
    const s=b.declaration;
    if(s.kind!=="local"||s.names.length!==1||s.values.length!==1||s.debugDeclaration||s.slotDefinitions||
       s.definition?.debugName||!b.reads.length||b.reads.some(r=>r.declarationRoot)||b.writes.length)continue;
    const t=s.values[0];
    if(t?.kind!=="table"||t.fields.length||!t.nativeTableSite)continue;
    const {ownerProtoId,pc,register}=t.nativeTableSite,p=raw.prototypes[ownerProtoId],n=normal.prototypes[ownerProtoId];
    if(!p?.lineInfo||!n||!p.locals.length||p.instructions.length>2048)continue;
    const norm=n.instructions.find(i=>i.pc===pc);
    if(!norm)continue;
    const at=p.instructions.findIndex(i=>i.pc===(norm.originalPc??norm.pc));
    const alloc=p.instructions[at], sibling=p.instructions[at+1];
    if(alloc?.opcode!==Opcode.NEWTABLE||alloc.a!==register||alloc.b!==0||alloc.aux!==0||
       sibling?.opcode!==Opcode.NEWTABLE||sibling.a!==register+1)continue;
    const labels=p.locals.filter(l=>l.register===register&&l.startPc>sibling.pc&&l.startPc<=sibling.pc+28&&l.endPc>l.startPc);
    if(labels.length!==1)continue;
    const label=labels[0]!;
    const partner=p.locals.filter(l=>l.register===register+1&&l.startPc===label.startPc&&l.endPc===label.endPc);
    if(partner.length!==1||p.locals.some(l=>l!==label&&l.register===register&&l.endPc>alloc.pc&&l.startPc<label.startPc))continue;
    const end=p.instructions.findIndex(i=>i.pc===label.startPc),last=p.instructions[end-1];
    if(!last||end<=at+2||last.a===register||
       !(last.opcode===Opcode.SETTABLE&&last.b===register+1||last.opcode===Opcode.SETTABLEKS&&last.b===register+1||
         last.opcode===Opcode.SETTABLEN&&last.b===register+1||last.opcode===Opcode.SETLIST&&last.a===register+1))continue;
    if(p.instructions.slice(at+1,end).some(i=>i.defs.includes(register)||i.uses.includes(register)||
       (i.capture&&i.capture.type!==CaptureType.UPVAL&&i.capture.source===register)))continue;
    const name=label.name;
    if(name===b.name||!isValidIdentifier(name)||types.has(name)||types.has(b.name)||before.globals.has(name))continue;
    const write=(value:string)=>{
      s.names[0]=value;
      for(const ref of b.reads)ref.node.name=value;
    };
    write(name);
    if(equalBindings()){
      s.debugDeclaration={prototypeId:p.id,register,startPc:label.startPc,endPc:label.endPc};
    }else write(b.name);
  }
  return ast;
}
