import {analyzeBindings} from "../analysis/Bindings.js";
import {ident,type Chunk,type Statement} from "../ast/Ast.js";
import {CaptureType,Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";
import {isValidIdentifier} from "./Naming.js";

/** A once-read, native debug-named string array can be inlined at its sole
 * call site. Recover the local only with the complete native initializer
 * and its exact argument MOVE. Hoist only out of a pure local-callee read. */
export function restoreNativeInlineArrayLabels(ast:Chunk,normal:BytecodeModule,raw:BytecodeModule):Chunk {
  const id=raw.mainProtoId,p=raw.prototypes[id],n=normal.prototypes[id];
  if(!p?.lineInfo||!n||!p.locals.length||p.instructions.length>1800||
     !p.instructions.some(i=>i.opcode===Opcode.SETLIST))return ast;
  const lex=analyzeBindings(ast.body);
  const reserved=new Set([...lex.globals,...lex.bindings.map(b=>b.name)]);
  const readOnlyLocal=new Set(lex.bindings.filter(b=>!b.writes.length).flatMap(b=>b.reads.map(r=>r.node)));
  const remaining:unknown[]=[ast.body];
  let fuel=60_000;
  while(remaining.length&&fuel-->0){
    const node=remaining.pop();
    if(!node||typeof node!=="object")continue;
    for(const [k,v] of Object.entries(node)){
      if(["types","paramTypes","returnType","genericParams","varargType"].includes(k)){
        for(const t of Array.isArray(v)?v:[v])if(typeof t==="string")
          for(const word of t.match(/[A-Za-z_]\w*/g)??[])reserved.add(word);
      }else remaining.push(v);
    }
  }
  if(remaining.length)return ast;
  const nativePc=(pc:number)=>{
    const i=n.instructions.find(x=>x.pc===pc);return i?.originalPc??i?.pc;
  };
  const code=p.instructions;
  const plans=new Map<Statement,Statement>();
  for(const s of ast.body.statements){
    if(s.kind!=="local"||s.values.length!==1)continue;
    const call=s.values[0];
    if(call?.kind!=="call"||call.open||call.args.length!==1||call.evaluation?.ownerProtoId!==id||
       call.evaluation.operandPcs.length!==2)continue;
    const callee=call.callee;
    const ref=callee.kind==="identifier"?callee:
      callee.kind==="binary"&&callee.op==="and"&&callee.left.kind==="literal"&&callee.left.value===true
       &&callee.right.kind==="identifier"?callee.right:undefined;
    if(!ref||!readOnlyLocal.has(ref))continue;
    const table=call.args[0];
    if(table?.kind!=="table"||table.nativeTableSite?.ownerProtoId!==id||
       !table.fields.length||table.fields.length>32||table.fields.some(f=>f.key||f.name||
         f.value.kind!=="literal"||typeof f.value.value!=="string"))continue;
    const site=table.nativeTableSite,reg=site.register,at=code.findIndex(i=>i.pc===nativePc(site.pc));
    const init=code[at], end=at+1+table.fields.length, stores=code[end];
    if(init?.opcode!==Opcode.NEWTABLE||init.a!==reg||init.b!==0||init.aux!==table.fields.length||
       stores?.opcode!==Opcode.SETLIST||stores.a!==reg||stores.b!==reg+1||stores.aux!==1||
       stores.c!==table.fields.length+1||!table.fields.every((f,j)=>{
         const v=code[at+1+j],k=p.constants[v?.constantIndex??-1];
         return !!v&&(v.opcode===Opcode.LOADK||v.opcode===Opcode.LOADKX)&&v.a===reg+j+1&&k?.kind==="string"&&
           f.value.kind==="literal"&&k.value===f.value.value;
       }))continue;
    if(code.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>init.pc&&i.jumpTarget<=stores.pc))continue;
    const labels=p.locals.filter(l=>l.register===reg&&l.startPc===stores.pc+stores.width&&l.endPc>l.startPc);
    if(labels.length!==1)continue;
    const label=labels[0]!;
    if(!isValidIdentifier(label.name)||reserved.has(label.name))continue;
    const callAt=code.findIndex(i=>i.pc===nativePc(call.evaluation!.pc)), start=code[callAt], move=code[callAt-1];
    if(start?.opcode!==Opcode.CALL||start.b!==2||move?.opcode!==Opcode.MOVE||move.a!==start.a+1||move.b!==reg||
       move.pc<label.startPc||move.pc>=label.endPc||code.some(i=>i.jumpTarget===start.pc))continue;
    const during=code.filter(i=>i.pc>=label.startPc&&i.pc<label.endPc);
    if(during.some(i=>i.defs.includes(reg)||i!==move&&i.uses.includes(reg)||
       i.capture&&i.capture.type!==CaptureType.UPVAL&&i.capture.source===reg))continue;
    const local={kind:"local" as const,names:[label.name],values:[table],debugDeclaration:{
      prototypeId:id,register:reg,startPc:label.startPc,endPc:label.endPc,
    }};
    call.args[0]=ident(label.name);
    plans.set(s,local);
    reserved.add(label.name);
  }
  if(plans.size)ast.body.statements=ast.body.statements.flatMap(s=>plans.has(s)?[plans.get(s)!,s]:[s]);
  return ast;
}
