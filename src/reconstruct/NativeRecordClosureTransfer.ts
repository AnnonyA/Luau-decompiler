import {analyzeBindings} from "../analysis/Bindings.js";
import type {Chunk,FunctionExpression,TableField} from "../ast/Ast.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule} from "../decode/Prototype.js";
import {isValidIdentifier} from "./Naming.js";

/** Move a split field closure back into its private native record. The
 * temporary record and its initialized member must reach the exact MOVE
 * that commits the record to the original lexical slot. */
export function recoverNativeRecordClosureTransfer(ast:Chunk,normal:BytecodeModule,raw:BytecodeModule):Chunk {
  if(!raw.prototypes.some(p=>p.instructions.some(i=>i.opcode===Opcode.DUPTABLE)&&
      p.instructions.some(i=>i.opcode===Opcode.NEWCLOSURE)))return ast;
  const {bindings}=analyzeBindings(ast.body);
  for(const b of bindings){
    const decl=b.declaration;
    if(decl.kind!=="local"||decl.names.length!==1||decl.values.length!==1||decl.debugDeclaration||
      decl.definition?.debugName||decl.slotDefinitions||decl.types?.some(Boolean)||
      b.captured||b.writes.length||b.reads.length!==2)continue;
    const t=decl.values[0],body=b.scope.statements,index=body.indexOf(decl);
    if(t?.kind!=="table"||!t.nativeTableSite||index<0)continue;
    const fn=body[index+1],consume=body[index+2];
    const [setRead,useRead]=b.reads;
    if(fn?.kind!=="function-decl"||fn.local||fn.closureIdentity||!fn.creationSite||
      setRead?.statement!==fn||!setRead.declarationRoot||setRead.scope!==b.scope||
      consume?.kind!=="assign"||consume.targets.length!==1||consume.targets[0]?.kind!=="identifier"||
      consume.values.length!==1||useRead?.statement!==consume||useRead.scope!==b.scope||
      useRead.node!==consume.values[0])continue;
    const member=fn.name.startsWith(b.name+".")?fn.name.slice(b.name.length+1):"";
    if(!isValidIdentifier(member))continue;
    const {ownerProtoId:id,pc,register}=t.nativeTableSite,p=raw.prototypes[id],n=normal.prototypes[id];
    if(!p?.lineInfo||!n||fn.creationSite.ownerProtoId!==id)continue;
    const pos=p.instructions.findIndex(i=>i.pc===pc),alloc=p.instructions[pos],closure=p.instructions[pos+1];
    const normalized=n.instructions.find(i=>i.pc===fn.creationSite!.pc);
    if(alloc?.opcode!==Opcode.DUPTABLE||alloc.a!==register||closure?.opcode!==Opcode.NEWCLOSURE||
      closure.a!==register+1||!normalized||closure.pc!==(normalized.originalPc??normalized.pc))continue;
    const child=raw.prototypes[p.childProtoIds[closure.d]??-1],template=p.constants[alloc.d];
    if(!child||child.debugName!==member||child.numParams!==fn.params.length||child.isVararg!==fn.isVararg||
      child.numUpvalues>32||template?.kind!=="tableWithConstants"||
      template.entries.length!==t.fields.length+1||template.entries.length>20)continue;
    const entries=template.entries;
    const slot=entries.at(-1), key=slot&&p.constants[slot.key];
    if(!slot||slot.value!==-1||key?.kind!=="string"||key.value!==member||
      new Set(entries.map(x=>x.key)).size!==entries.length)continue;
    const fields:TableField[]=[];
    for(const [k,field] of t.fields.entries()){
      const entry=entries[k]!,rawKey=p.constants[entry.key],value=p.constants[entry.value];
      if(rawKey?.kind!=="string"||rawKey.value!==field.name||field.key||field.list||
        field.value.kind!=="literal"||!value||!("value" in value)||!Object.is(value.value,field.value.value))break;
      fields.push(field);
    }
    if(fields.length!==t.fields.length)continue;
    const end=pos+2+child.numUpvalues, store=p.instructions[end], move=p.instructions[end+1];
    if(store?.opcode!==Opcode.SETTABLEKS||store.a!==closure.a||store.b!==register||
      store.constantIndex!==slot.key||move?.opcode!==Opcode.MOVE||move.b!==register||move.a>=register||
      p.instructions.slice(pos+2,end).some(i=>i.opcode!==Opcode.CAPTURE||(i.a!==2&&i.b===register))||
      p.instructions.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>alloc.pc&&i.jumpTarget<=move.pc)||
      p.locals.some(l=>l.register===register&&l.startPc<=move.pc&&l.endPc>alloc.pc))continue;
    const allocationLine=lineAt(p,alloc.pc), closureLine=lineAt(p,closure.pc), storeLine=lineAt(p,store.pc);
    if(allocationLine===undefined||closureLine===undefined||storeLine!==closureLine||allocationLine>closureLine||
      lineAt(p,move.pc)!==closureLine)continue;
    const {kind:_,name:__,local:___,...same}=fn;
    const value:FunctionExpression={...same,kind:"function-expr",debugName:member};
    fields.push({name:member,value});
    body.splice(index,3,{...consume,values:[{...t,fields}]});
  }
  return ast;
}
