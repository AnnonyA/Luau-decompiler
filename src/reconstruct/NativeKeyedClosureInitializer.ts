import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression} from "../ast/Ast.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule} from "../decode/Prototype.js";
import {isValidIdentifier} from "./Naming.js";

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
    if(template?.kind!=="table"||template.keys.length!==1)continue;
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
    const {kind:_,name:__,local:___,...detail}=before;
    body.splice(index-1,3,{...decl,values:[{...t,fields:[{name,value:{...detail,kind:"function-expr",debugName:name}}]}]});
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
