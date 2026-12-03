import {analyzeBindings, type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk, Expression, Statement, TableField} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";
import {isValidIdentifier} from "./Naming.js";

const loads=new Set([Opcode.MOVE,Opcode.LOADNIL,Opcode.LOADB,Opcode.LOADN,Opcode.LOADK,
  Opcode.GETIMPORT,Opcode.GETUPVAL,Opcode.GETGLOBAL,Opcode.GETTABLEKS,Opcode.GETTABLE,Opcode.GETTABLEN]);
/** Reclaim a private DUPTABLE-backed constructor split up by the AST
 * builder. Template placeholders must be filled in native source order
 * before the table can escape. Neither stores nor effectful values move. */
export function recoverNativePrivateTemplateRecords(ast:Chunk, normal:BytecodeModule, raw:BytecodeModule):Chunk {
  const eligible = new Set(raw.prototypes.filter(p=>p.instructions.some(i=>{
    const k=i.opcode===Opcode.DUPTABLE?p.constants[i.d]:undefined;
    return k?.kind==="tableWithConstants" && k.entries.filter(e=>e.value<0).length>=2;
  })).map(p=>p.id));
  if(!eligible.size)return ast;
  const {bindings}=analyzeBindings(ast.body);
  const byDeclaration=new Map<object,LexicalBinding>();
  const byRead=new Map<Expression,LexicalBinding|null>();
  for(const b of bindings){
    if(b.declaration.kind==="local" && b.declaration.names.length===1)byDeclaration.set(b.declaration,b);
    for(const {node} of b.reads){
      const prev=byRead.get(node);
      byRead.set(node,prev===undefined||prev===b?b:null);
    }
  }
  const body=rewriteBlocks(ast.body, b=>{
    const out:Statement[]=[];
    for(let n=0;n<b.statements.length;n++){
      const stmt=b.statements[n]!;
      const replacement=((): {stmt:Statement; tail:number}|undefined=>{
        if(stmt.kind!=="local" || stmt.values.length!==1 || stmt.definition?.debugName || stmt.debugDeclaration)return;
        const table=stmt.values[0], owner=byDeclaration.get(stmt);
        if(table?.kind!=="table" || !table.nativeTableSite || !owner || owner.captured || owner.writes.length)return;
        const {ownerProtoId:id,pc,register}=table.nativeTableSite;
        if(!eligible.has(id))return;
        const p=raw.prototypes[id]!,normalProto=normal.prototypes[id];
        if(!normalProto)return;
        const origin=(at:number)=>{const i=normalProto.instructions.find(x=>x.pc===at);return i?.originalPc??i?.pc;};
        const at=p.instructions.findIndex(x=>x.pc===origin(pc)), ins=p.instructions[at];
        if(ins?.opcode!==Opcode.DUPTABLE || ins.a!==register)return;
        const k=p.constants[ins.d];
        if(k?.kind!=="tableWithConstants" || k.entries.length!==table.fields.length || k.entries.length>20)return;
        const fieldNames=new Set<string>(), dynamic:number[]=[];
        for(let i=0;i<k.entries.length;i++){
          const e=k.entries[i]!, field=table.fields[i], key=p.constants[e.key];
          if(!field || key?.kind!=="string" || field.name!==key.value || !isValidIdentifier(key.value) ||
             field.key || field.list || fieldNames.has(key.value) || field.value.kind!=="literal")return;
          fieldNames.add(key.value);
          if(e.value<0){
            if(field.value.value!==null)return;
            dynamic.push(i);
          }else{
            const v=p.constants[e.value];
            if(!v || !("value" in v) || !Object.is(v.value,field.value.value))return;
          }
        }
        if(dynamic.length<2)return;
        const fields:TableField[]=[...table.fields], knownReads=new Set<Expression>();
        let cursor=at+1;
        for(const [index,pos] of dynamic.entries()){
          const field=fields[pos]!, next=b.statements[n+index+1], key=k.entries[pos]!.key;
          if(next?.kind!=="assign"||next.targets.length!==1||next.values.length!==1)return;
          const lhs=next.targets[0], rhs=next.values[0]!;
          if(lhs?.kind!=="property"||lhs.name!==field.name||lhs.object.kind!=="identifier"||
             byRead.get(lhs.object)!==owner)return;
          knownReads.add(lhs.object);
          let value=rhs;
          for(let d=0;d<8&&value.kind==="paren";d++)value=value.expression;
          const calls=value.kind==="call" || value.kind==="method-call";
          const creates=value.kind==="table" && value.fields.length===0;
          if(!calls && !creates && value.kind!=="identifier" && value.kind!=="literal")return;
          const begin=cursor;
          while(cursor<p.instructions.length && cursor-at<=100){
            const step=p.instructions[cursor]!;
            if(step.opcode===Opcode.SETTABLEKS && step.b===register)break;
            if(step.jumpTarget!==undefined || step.uses.includes(register) || step.defs.includes(register))return;
            if(!loads.has(step.opcode) && !(step.opcode===Opcode.NEWTABLE && creates) &&
                !(step.call && calls && step.call.resultCount===1 && step.call.argumentCount!=="multret"))return;
            cursor++;
          }
          const set=p.instructions[cursor];
          if(set?.opcode!==Opcode.SETTABLEKS || set.b!==register || set.constantIndex!==key ||
             set.a===register || cursor-at>100)return;
          const lane=p.instructions.slice(begin,cursor);
          if(value.kind==="call"||value.kind==="method-call"){
            const ev=value.evaluation, call=lane.at(-1);
            if(ev?.ownerProtoId!==id || !call?.call || origin(ev.pc)!==call.pc ||
               call.a!==set.a || lane.filter(x=>x.call).length!==1)return;
          }else if(value.kind==="table"){
            const v=value.nativeTableSite, alloc=lane.at(-1);
            if(v?.ownerProtoId!==id || alloc?.opcode!==Opcode.NEWTABLE ||
               origin(v.pc)!==alloc.pc || v.register!==set.a || alloc.a!==set.a ||
               lane.filter(x=>x.opcode===Opcode.NEWTABLE).length!==1)return;
          }
          fields[pos]={...field,value:rhs};
          cursor++;
        }
        const end=p.instructions[cursor-1]!.pc;
        if(p.locals.some(l=>l.register===register && l.startPc<=end && l.endPc>ins.pc) ||
          p.instructions.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>ins.pc&&i.jumpTarget<=end))return;
        for(const read of owner.reads){
          if(knownReads.has(read.node))continue;
          if(read.scope!==b || b.statements.indexOf(read.statement)<=n+dynamic.length)return;
        }
        return {stmt:{...stmt,values:[{...table,fields}]},tail:dynamic.length};
      })();
      out.push(replacement?.stmt??stmt);
      if(replacement)n+=replacement.tail;
    }
    return out.length===b.statements.length?b:{...b,statements:out};
  });
  return body===ast.body?ast:{...ast,body};
}
