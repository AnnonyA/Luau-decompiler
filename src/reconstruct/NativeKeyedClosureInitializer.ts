import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression,TableField} from "../ast/Ast.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule,type Prototype} from "../decode/Prototype.js";
import type {DecodedInstruction} from "../decode/DecodedInstruction.js";
import {isValidIdentifier} from "./Naming.js";

function nativeRecordLiteral(p:Prototype, op:DecodedInstruction):string|number|boolean|undefined {
  if(op.opcode===Opcode.LOADN)return op.d;
  if(op.opcode===Opcode.LOADB&&op.c===0&&op.b<=1)return op.b===1;
  if(op.opcode!==Opcode.LOADK&&op.opcode!==Opcode.LOADKX)return;
  const v=p.constants[op.constantIndex??-1];
  if(v?.kind==="string"||v?.kind==="boolean"||v?.kind==="number"&&Number.isFinite(v.value))return v.value;
}

/** A reserved key and a contiguous native closure write constitute one
 * constructor, not a displayed placeholder value followed by a mutation. */
export function recoverNativeKeyedClosureInitializer(ast:Chunk,normal:BytecodeModule,raw:BytecodeModule):Chunk {
  const {bindings}=analyzeBindings(ast.body);
  const owners=new Map<Expression,LexicalBinding|null>();
  for(const b of bindings)for(const r of b.reads){
    const previous=owners.get(r.node);
    owners.set(r.node,previous===undefined||previous===b?b:null);
  }
  for(const b of bindings){
    const decl=b.declaration,body=b.scope.statements;
    if(decl.kind!=="local"||decl.names.length!==1||decl.values.length!==1||b.writes.length||b.reads.length<2)continue;
    const t=decl.values[0];
    if(t?.kind!=="table"||!t.nativeTableSite||t.fields.length>1)continue;
    const index=body.indexOf(decl),before=body[index-1],after=body[index+1];
    if(index<=0||before?.kind!=="function-decl"||!before.local||before.closureIdentity||!before.creationSite||
      after?.kind!=="assign"||after.targets.length!==1||after.values.length!==1)continue;
    const lhs=after.targets[0],rhs=after.values[0];
    if(lhs?.kind!=="index"||lhs.table.kind!=="identifier"||owners.get(lhs.table)!==b||lhs.key.kind!=="literal"||
      typeof lhs.key.value!=="string"||rhs?.kind!=="identifier")continue;
    const name=lhs.key.value,temp=owners.get(rhs);
    if(!isValidIdentifier(name)||!temp||temp.declaration!==before||temp.scope!==b.scope||temp.captured||
      temp.writes.length||temp.reads.length!==1||temp.reads[0]?.node!==rhs||
      b.reads[0]?.node!==lhs.table||b.reads[0]?.statement!==after)continue;
    const field=t.fields[0];
    if(field&&(field.name!==name||field.key||field.list||field.value.kind!=="literal"||field.value.value!==0))continue;
    const site=t.nativeTableSite,p=raw.prototypes[site.ownerProtoId],n=normal.prototypes[site.ownerProtoId];
    if(!p?.lineInfo||!n||before.creationSite.ownerProtoId!==p.id)continue;
    const code=p.instructions,at=code.findIndex(x=>x.pc===site.pc),alloc=code[at];
    if(alloc?.opcode!==Opcode.DUPTABLE||alloc.a!==site.register)continue;
    const template=p.constants[alloc.d];
    if(template?.kind!=="table"||template.keys.length<1||template.keys.length>6||
      new Set(template.keys).size!==template.keys.length)continue;
    const wanted=p.constants[template.keys[0]!];
    if(wanted?.kind!=="string"||wanted.value!==name)continue;
    const [key,create,store]=code.slice(at+1,at+4),origin=n.instructions.find(x=>x.pc===before.creationSite!.pc);
    if(!key||!create||!store||!origin||(key.opcode!==Opcode.LOADK&&key.opcode!==Opcode.LOADKX)||
      key.constantIndex!==template.keys[0]||key.a!==alloc.a+1||create.opcode!==Opcode.NEWCLOSURE||
      create.pc!==(origin.originalPc??origin.pc)||create.a!==key.a+1||store.opcode!==Opcode.SETTABLE||
      store.a!==create.a||store.b!==alloc.a||store.c!==key.a)continue;
    const child=raw.prototypes[p.childProtoIds[create.d]??-1];
    if(!child||child.numUpvalues!==0||child.debugName!==name||child.numParams!==before.params.length||child.isVararg!==before.isVararg||
      lineAt(p,key.pc)!==lineAt(p,create.pc)||lineAt(p,create.pc)!==lineAt(p,store.pc)||
      p.locals.some(l=>l.startPc<=store.pc&&l.endPc>alloc.pc&&(l.register===alloc.a||l.register===key.a||l.register===create.a))||
      code.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>alloc.pc&&i.jumpTarget<=store.pc))continue;
    // A trailing primitive field may have spilled alongside the closure.
    // Match the original reserved keys and each adjacent key/value/store.
    const fields:TableField[]=[];
    let last=store;
    for(let j=1;j<template.keys.length;j++){
      const fieldStmt=body[index+1+j], label=p.constants[template.keys[j]!];
      const [nextKey,value,write]=code.slice(at+1+j*3,at+4+j*3);
      if(fieldStmt?.kind!=="assign"||fieldStmt.targets.length!==1||fieldStmt.values.length!==1||
        label?.kind!=="string"||!isValidIdentifier(label.value)||!nextKey||!value||!write||
        (nextKey.opcode!==Opcode.LOADK&&nextKey.opcode!==Opcode.LOADKX)||nextKey.constantIndex!==template.keys[j]||
        nextKey.a!==key.a||value.a!==create.a||write.opcode!==Opcode.SETTABLE||
        write.a!==value.a||write.b!==alloc.a||write.c!==nextKey.a||
        lineAt(p,nextKey.pc)!==lineAt(p,value.pc)||lineAt(p,value.pc)!==lineAt(p,write.pc))break;
      const dst=fieldStmt.targets[0]!,rhs=fieldStmt.values[0]!;
      const receiver=dst.kind==="index"?dst.table:dst.kind==="property"?dst.object:undefined;
      const spelling=dst.kind==="index"&&dst.key.kind==="literal"?dst.key.value:dst.kind==="property"?dst.name:undefined;
      if(!receiver||owners.get(receiver)!==b||spelling!==label.value||
        b.reads[j]?.node!==receiver||b.reads[j]?.statement!==fieldStmt||rhs.kind!=="literal"||
        !Object.is(nativeRecordLiteral(p,value),rhs.value))break;
      fields.push({name:label.value,value:rhs});
      last=write;
    }
    if(fields.length!==template.keys.length-1||
      last!==store&&(p.locals.some(l=>l.startPc<=last.pc&&l.endPc>alloc.pc&&(l.register===alloc.a||l.register===key.a||l.register===create.a))||
        code.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>alloc.pc&&i.jumpTarget<=last.pc)))continue;
    const {kind:_,name:__,local:___,...detail}=before;
    body.splice(index-1,3+fields.length,{...decl,values:[{...t,fields:[{name,value:{...detail,kind:"function-expr",debugName:name}},...fields]}]});
  }
  return ast;
}

/** Join a single native callback slot into its exact escaped second argument.
 * Keep both the recorded native lookup and the lexical target unchanged. */
export function recoverNativeKeyedMetatableCallback(ast:Chunk,normal:BytecodeModule,raw:BytecodeModule):Chunk {
  const {bindings,globalWrites}=analyzeBindings(ast.body);
  if(globalWrites.has("setmetatable"))return ast;
  const owner=new Map<Expression,LexicalBinding|null>();
  for(const b of bindings)for(const r of b.reads){
    const old=owner.get(r.node);owner.set(r.node,old===undefined||old===b?b:null);
  }
  for(const b of bindings){
    const f=b.declaration,read=b.reads[0];
    if(f.kind!=="function-decl"||!f.local||!f.creationSite||f.closureIdentity||b.captured||
      b.writes.length||b.reads.length!==1||!read||read.scope!==b.scope)continue;
    const body=b.scope.statements,stmt=read.statement,index=body.indexOf(stmt);
    if(index<1||body[index-1]!==f||stmt.kind!=="expression-stmt")continue;
    const call=stmt.expression;
    if(call.kind!=="call"||call.open||call.args.length!==2||call.callee.kind!=="identifier")continue;
    const receiver=call.args[0],t=call.args[1],value=owner.get(call.callee)?.declaration;
    if(receiver?.kind!=="identifier"||!owner.get(receiver)||t?.kind!=="table"||!t.nativeTableSite||t.fields.length!==1||
      value?.kind!=="local"||value.names.length!==1||value.values.length!==1||value.values[0]?.kind!=="identifier"||
      value.values[0].name!=="setmetatable"||owner.has(value.values[0]))continue;
    const field=t.fields[0]!,key=field.name??
      (field.key?.kind==="literal"&&typeof field.key.value==="string"?field.key.value:undefined);
    if(!key?.startsWith("__")||!isValidIdentifier(key)||field.value!==read.node||field.list)continue;
    const site=t.nativeTableSite, p=raw.prototypes[site.ownerProtoId],n=normal.prototypes[site.ownerProtoId];
    if(!p?.lineInfo||!n||f.creationSite.ownerProtoId!==p.id||call.evaluation?.ownerProtoId!==p.id||
      value.definition?.prototypeId!==p.id)continue;
    const code=p.instructions,at=code.findIndex(i=>i.pc===site.pc),table=code[at];
    const load=code[at-2],receiverMove=code[at-1];
    if(table?.opcode!==Opcode.DUPTABLE||table.a!==site.register||receiverMove?.opcode!==Opcode.MOVE||
      receiverMove.a!==table.a-1||receiverMove.b>=receiverMove.a||load?.opcode!==Opcode.GETGLOBAL||load.a!==table.a-2||
      load.pc!==value.definition.pc)continue;
    const symbol=p.constants[load.constantIndex??-1],template=p.constants[table.d];
    if(symbol?.kind!=="string"||symbol.value!=="setmetatable"||template?.kind!=="table"||template.keys.length!==1)continue;
    const [keyLoad,create]=code.slice(at+1,at+3), label=p.constants[template.keys[0]!];
    const closure=n.instructions.find(i=>i.pc===f.creationSite!.pc), invoke=n.instructions.find(i=>i.pc===call.evaluation!.pc);
    if(label?.kind!=="string"||label.value!==key||!keyLoad||
      (keyLoad.opcode!==Opcode.LOADK&&keyLoad.opcode!==Opcode.LOADKX)||keyLoad.constantIndex!==template.keys[0]||
      keyLoad.a!==table.a+1||create?.opcode!==Opcode.NEWCLOSURE||create.a!==table.a+2||
      (closure?.originalPc??closure?.pc)!==create.pc)continue;
    const child=raw.prototypes[p.childProtoIds[create.d]??-1];
    if(!child||child.numUpvalues>32||child.debugName!==key||
      child.numParams!==f.params.length||child.isVararg!==f.isVararg)continue;
    const finish=at+3+child.numUpvalues,store=code[finish],nativeCall=code[finish+1];
    if(store?.opcode!==Opcode.SETTABLE||store.a!==create.a||store.b!==table.a||store.c!==keyLoad.a||
      !nativeCall||(nativeCall.opcode!==Opcode.CALL&&nativeCall.opcode!==Opcode.CALLFB)||
      nativeCall.a!==load.a||nativeCall.b!==3||nativeCall.c!==1||nativeCall.pc!==(invoke?.originalPc??invoke?.pc)||
      code.slice(at+3,finish).some(i=>i.opcode!==Opcode.CAPTURE||i.a>2||i.a!==2&&i.b>=table.a)||
      lineAt(p,keyLoad.pc)!==lineAt(p,create.pc)||lineAt(p,create.pc)!==lineAt(p,store.pc)||
      p.locals.some(l=>l.register>=table.a&&l.register<=create.a&&l.startPc<=nativeCall.pc&&l.endPc>table.pc)||
      code.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>load.pc&&i.jumpTarget<=nativeCall.pc))continue;
    const {kind:_,name:__,local:___,...detail}=f;
    const callback={...detail,kind:"function-expr" as const,debugName:key};
    body.splice(index-1,2,{...stmt,expression:{...call,args:[receiver,{...t,fields:[{name:key,value:callback}]}]}});
  }
  return ast;
}

/** Recover a fresh function in the second private argument of a returned
 * metatable call. The native global lookup precedes both constructors, and
 * the first constructor contains only one previously live local value. */
export function recoverNativeReturnedMetatableClosure(ast:Chunk,normal:BytecodeModule,raw:BytecodeModule):Chunk {
  if(!raw.prototypes.some(p=>p.constants.some(k=>k.kind==="string"&&k.value==="setmetatable")))return ast;
  const {bindings}=analyzeBindings(ast.body);
  const owners=new Map<Expression,LexicalBinding|null>();
  for(const b of bindings)for(const r of b.reads){
    const previous=owners.get(r.node);
    owners.set(r.node,previous===undefined||previous===b?b:null);
  }
  for(const b of bindings){
    const f=b.declaration, use=b.reads[0];
    if(f.kind!=="function-decl"||!f.local||!f.creationSite||f.closureIdentity||b.captured||
       b.writes.length||b.reads.length!==1||!use||use.scope!==b.scope)continue;
    const body=b.scope.statements, stmt=use.statement, at=body.indexOf(stmt);
    if(at<2||at!==body.length-1||body[at-1]!==f||stmt.kind!=="return"||stmt.values.length!==1)continue;
    const call=stmt.values[0];
    if(call?.kind!=="call"||call.args.length!==2||call.callee.kind!=="identifier"||!call.evaluation)continue;
    const holder=owners.get(call.callee), decl=holder?.declaration;
    if(!holder||holder.scope!==b.scope||holder.writes.length||holder.reads.length!==1||holder.captured||
       decl?.kind!=="local"||body[at-2]!==decl||decl.debugDeclaration||decl.slotDefinitions||
       decl.definition?.debugName||decl.names.length!==1||decl.values.length!==1||decl.types?.some(Boolean))continue;
    const global=decl.values[0];
    if(global?.kind!=="identifier"||global.name!=="setmetatable"||owners.has(global))continue;
    const [record,meta]=call.args;
    if(record?.kind!=="table"||meta?.kind!=="table"||!record.nativeTableSite||!meta.nativeTableSite||
       record.fields.length!==1||meta.fields.length!==1)continue;
    const field=record.fields[0]!, method=meta.fields[0]!;
    const spelled=(x:typeof field)=>x.name??(x.key?.kind==="literal"&&typeof x.key.value==="string"?x.key.value:undefined);
    const fieldKey=spelled(field), methodKey=spelled(method);
    if(!fieldKey||!isValidIdentifier(fieldKey)||field.list||
       field.value.kind!=="identifier"||!owners.get(field.value)||!methodKey?.startsWith("__")||
       !isValidIdentifier(methodKey)||method.list||method.value!==use.node)continue;
    const {ownerProtoId:id,pc,register}=record.nativeTableSite, q=meta.nativeTableSite;
    const p=raw.prototypes[id], n=normal.prototypes[id];
    if(!p?.lineInfo||!n||q.ownerProtoId!==id||f.creationSite.ownerProtoId!==id||
       call.evaluation.ownerProtoId!==id||decl.definition?.prototypeId!==id)continue;
    const code=p.instructions, pos=code.findIndex(i=>i.pc===pc);
    const [load,first,k1,s1,second,k2,create]=code.slice(pos-1,pos+6);
    if(pos<1||load?.opcode!==Opcode.GETGLOBAL||load.a!==register-1||load.pc!==decl.definition.pc||
       first?.opcode!==Opcode.DUPTABLE||first.a!==register||!k1||
       (k1.opcode!==Opcode.LOADK&&k1.opcode!==Opcode.LOADKX)||k1.a!==register+1||
       s1?.opcode!==Opcode.SETTABLE||s1.b!==register||s1.c!==k1.a||s1.a>=load.a||
       second?.opcode!==Opcode.DUPTABLE||second.pc!==q.pc||second.a!==q.register||second.a!==register+1||
       !k2||(k2.opcode!==Opcode.LOADK&&k2.opcode!==Opcode.LOADKX)||k2.a!==second.a+1||
       create?.opcode!==Opcode.NEWCLOSURE||create.a!==k2.a+1)continue;
    const lookup=p.constants[load.constantIndex??-1];
    if(lookup?.kind!=="string"||lookup.value!=="setmetatable")continue;
    const rTemplate=p.constants[first.d], mTemplate=p.constants[second.d];
    if(rTemplate?.kind!=="table"||rTemplate.keys.length!==1||rTemplate.keys[0]!==k1.constantIndex||
       mTemplate?.kind!=="table"||mTemplate.keys.length!==1||mTemplate.keys[0]!==k2.constantIndex)continue;
    const rKey=p.constants[rTemplate.keys[0]!], mKey=p.constants[mTemplate.keys[0]!];
    if(rKey?.kind!=="string"||rKey.value!==fieldKey||mKey?.kind!=="string"||mKey.value!==methodKey)continue;
    const child=raw.prototypes[p.childProtoIds[create.d]??-1];
    const origin=n.instructions.find(i=>i.pc===f.creationSite!.pc);
    const invocation=n.instructions.find(i=>i.pc===call.evaluation!.pc);
    if(!child||child.debugName!==methodKey||child.numParams!==f.params.length||child.isVararg!==f.isVararg||
       child.numUpvalues>32||create.pc!==(origin?.originalPc??origin?.pc))continue;
    const end=pos+6+child.numUpvalues;
    const [finish,invoke,ret]=code.slice(end,end+3);
    if(finish?.opcode!==Opcode.SETTABLE||finish.a!==create.a||finish.b!==second.a||finish.c!==k2.a||
       (invoke?.opcode!==Opcode.CALL&&invoke?.opcode!==Opcode.CALLFB)||invoke.a!==load.a||
       invoke.b!==3||invoke.c!==0||invoke.pc!==(invocation?.originalPc??invocation?.pc)||
       ret?.opcode!==Opcode.RETURN||ret.a!==load.a||ret.b!==0||
       code.slice(pos+6,end).some(i=>i.opcode!==Opcode.CAPTURE||i.a>2||i.a!==2&&i.b>=load.a)||
       code.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>load.pc&&i.jumpTarget<=ret.pc)||
       p.locals.some(l=>l.register>=load.a&&l.register<=create.a&&l.startPc<=ret.pc&&l.endPc>load.pc)||
       lineAt(p,k2.pc)!==lineAt(p,create.pc)||lineAt(p,create.pc)!==lineAt(p,finish.pc))continue;
    const {kind:_,name:__,local:___,...detail}=f;
    const callback={...detail,kind:"function-expr" as const,debugName:methodKey};
    body.splice(at-2,3,{...stmt,values:[{...call,callee:global,args:[record,{...meta,fields:[{name:methodKey,value:callback}]}]}]});
  }
  return ast;
}
