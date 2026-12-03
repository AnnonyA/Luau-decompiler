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
      template.entries.length>20)continue;
    const entries=template.entries;
    const slot=entries.at(-1), key=slot&&p.constants[slot.key];
    if(!slot||slot.value!==-1||key?.kind!=="string"||key.value!==member||
      new Set(entries.map(x=>x.key)).size!==entries.length)continue;
    // An omitted native template value may be spelled as a trailing nil
    // marker in the AST. It is not an executed source write: the proved raw
    // template slot is absent until the matching SETTABLEKS on the private
    // record. Keep non-nil, effectful and out-of-order placeholders intact.
    let initial=t.fields;
    if(initial.length===entries.length){
      const marker=initial.at(-1);
      if(!marker||marker.name!==member||marker.key||marker.list||
         marker.value.kind!=="literal"||marker.value.value!==null)continue;
      initial=initial.slice(0,-1);
    }
    if(entries.length!==initial.length+1)continue;
    const fields:TableField[]=[];
    for(const [k,field] of initial.entries()){
      const entry=entries[k]!,rawKey=p.constants[entry.key],value=p.constants[entry.value];
      if(rawKey?.kind!=="string"||rawKey.value!==field.name||field.key||field.list||
        field.value.kind!=="literal"||!value||!("value" in value)||!Object.is(value.value,field.value.value))break;
      fields.push(field);
    }
    if(fields.length!==initial.length)continue;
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

/** O0 emits dynamic SETTABLEs even for constant record keys. Rejoin only
 * a literal-only private initialization immediately before its bound MOVE. */
export function recoverNativeO0RecordClosureTransfer(ast:Chunk,normal:BytecodeModule,raw:BytecodeModule):Chunk {
  if(!raw.prototypes.some(p=>p.instructions.some(i=>i.opcode===Opcode.SETTABLE)&&
      p.instructions.some(i=>i.opcode===Opcode.NEWCLOSURE)))return ast;
  const {bindings}=analyzeBindings(ast.body);
  const owners=new Map<object,(typeof bindings)[number]|null>();
  for(const b of bindings)for(const r of b.reads){
    const old=owners.get(r.node);
    owners.set(r.node,old===undefined||old===b?b:null);
  }
  for(const b of bindings){
    const decl=b.declaration;
    if(decl.kind!=="local"||decl.names.length!==1||decl.values.length!==1||decl.debugDeclaration||
      decl.definition?.debugName||decl.slotDefinitions||decl.types?.some(Boolean)||b.captured||
      b.writes.length||b.reads.length!==2)continue;
    const t=decl.values[0],body=b.scope.statements,at=body.indexOf(decl);
    if(t?.kind!=="table"||!t.nativeTableSite||t.fields.length>12||at<0)continue;
    const fn=body[at+1],write=body[at+2],use=body[at+3];
    if(fn?.kind!=="function-decl"||!fn.local||!fn.creationSite||fn.closureIdentity||
      write?.kind!=="assign"||write.targets.length!==1||write.values.length!==1||
      use?.kind!=="assign"||use.targets.length!==1||use.targets[0]?.kind!=="identifier"||use.values.length!==1)continue;
    const lhs=write.targets[0], rhs=write.values[0], target=use.values[0];
    if(lhs?.kind!=="index"||lhs.table.kind!=="identifier"||lhs.key.kind!=="literal"||
      typeof lhs.key.value!=="string"||rhs?.kind!=="identifier"||target?.kind!=="identifier"||
      b.reads[0]?.node!==lhs.table||b.reads[0]?.statement!==write||b.reads[1]?.node!==target||b.reads[1]?.statement!==use)continue;
    const label=lhs.key.value,temp=owners.get(rhs);
    if(!isValidIdentifier(label)||temp?.declaration!==fn||temp.scope!==b.scope||temp.captured||
      temp.reads.length!==1||temp.reads[0]?.node!==rhs||temp.writes.length)continue;
    const {ownerProtoId:id,pc,register}=t.nativeTableSite,p=raw.prototypes[id],n=normal.prototypes[id];
    if(!p?.lineInfo||!n||fn.creationSite.ownerProtoId!==id)continue;
    const code=p.instructions,pos=code.findIndex(i=>i.pc===pc),alloc=code[pos];
    const map=n.instructions.find(i=>i.pc===fn.creationSite!.pc);
    if(alloc?.opcode!==Opcode.DUPTABLE||alloc.a!==register||!map)continue;
    const template=p.constants[alloc.d];
    if(template?.kind!=="table"||template.keys.length!==t.fields.length+1||
      new Set(template.keys).size!==template.keys.length)continue;
    const fields:TableField[]=[];
    const isLoad=(index:number|undefined, ins:typeof alloc|undefined, register:number)=>
      !!ins&&(ins.opcode===Opcode.LOADK||ins.opcode===Opcode.LOADKX)&&
      ins.a===register&&(index===undefined||ins.constantIndex===index);
    let cursor=pos+1;
    for(const [i,f] of t.fields.entries()){
      const k=template.keys[i]!,key=p.constants[k];
      const [loadK,loadV,store]=code.slice(cursor,cursor+3);
      const value=loadV&&p.constants[loadV.constantIndex??-1];
      const name=f.name??(f.key?.kind==="literal"?f.key.value:undefined);
      if(key?.kind!=="string"||name!==key.value||f.list||f.value.kind!=="literal"||
         !value||!("value" in value)||!Object.is(value.value,f.value.value)||
         !isLoad(k,loadK,register+1)||!isLoad(undefined,loadV,register+2)||
         store?.opcode!==Opcode.SETTABLE||store.a!==register+2||store.b!==register||store.c!==register+1)break;
      fields.push(f);
      cursor+=3;
    }
    if(fields.length!==t.fields.length)continue;
    const key=template.keys.at(-1)!,member=p.constants[key],keyLoad=code[cursor],create=code[cursor+1];
    if(member?.kind!=="string"||member.value!==label||!isLoad(key,keyLoad,register+1)||
      create?.opcode!==Opcode.NEWCLOSURE||create.a!==register+2||create.pc!==(map.originalPc??map.pc))continue;
    const child=raw.prototypes[p.childProtoIds[create.d]??-1];
    if(!child||child.debugName!==label||child.numParams!==fn.params.length||
      child.isVararg!==fn.isVararg||child.numUpvalues>32)continue;
    const end=cursor+2+child.numUpvalues,store=code[end],move=code[end+1];
    if(store?.opcode!==Opcode.SETTABLE||store.a!==create.a||store.b!==register||store.c!==register+1||
      move?.opcode!==Opcode.MOVE||move.b!==register||move.a>=register||
      code.slice(cursor+2,end).some(i=>i.opcode!==Opcode.CAPTURE||(i.a!==2&&i.b>=register))||
      code.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>alloc.pc&&i.jumpTarget<=move.pc)||
      p.locals.some(l=>l.register>=register&&l.register<=create.a&&l.startPc<=move.pc&&l.endPc>alloc.pc)||
      lineAt(p,keyLoad!.pc)!==lineAt(p,create.pc)||lineAt(p,create.pc)!==lineAt(p,store.pc)||
      lineAt(p,store.pc)!==lineAt(p,move.pc))continue;
    const {kind:_,name:__,local:___,...same}=fn;
    fields.push({name:label,value:{...same,kind:"function-expr",debugName:label}});
    body.splice(at,4,{...use,values:[{...t,fields}]});
  }
  return ast;
}
