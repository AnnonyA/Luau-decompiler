import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement,TableField,FunctionDeclaration} from "../ast/Ast.js";
import {Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";

const keyOf=(x:Expression|undefined)=>x?.kind==="literal"&&typeof x.value==="string"?x.value:undefined;
const member=(x:Expression)=>x.kind==="property"?{name:x.name,owner:x.object}:
  x.kind==="index"?{name:keyOf(x.key),owner:x.table}:undefined;

/** Some compiler profiles spell all template fields as explicit stores. A
 * private nested __index record can still be restored if raw writer order,
 * closure sites, debug scopes and every synthetic reference agree. */
export function recoverNativeIndexRecordO0Fold(ast:Chunk,normalized:BytecodeModule,raw:BytecodeModule):Chunk {
  if(!raw.prototypes.some(p=>p.constants.some(c=>c.kind==="string"&&c.value==="__index")))return ast;
  const {bindings}=analyzeBindings(ast.body);
  const owners=new Map<object,LexicalBinding|null>();
  for(const b of bindings)for(const {node} of b.reads){
    const old=owners.get(node);owners.set(node,old===undefined||old===b?b:null);
  }
  for(const b of bindings){
    const inner=b.declaration, ss=b.scope.statements;
    if(inner.kind!=="local"||inner.names.length!==1||inner.values.length!==1||inner.types?.some(Boolean)||
      inner.definition?.debugName||inner.debugDeclaration||b.captured||b.writes.length||
      b.reads.length<2||b.reads.length>9||b.reads.some(r=>r.declarationRoot||r.scope!==b.scope||owners.get(r.node)!==b))continue;
    const table=inner.values[0],tail=b.reads.at(-1)!,attach=tail.statement;
    if(table?.kind!=="table"||!table.nativeTableSite)continue;
    let outer:Statement|undefined,placeholder=false;
    if(attach.kind==="assign"&&attach.targets.length===1&&attach.values.length===1&&attach.values[0]===tail.node){
      const field=member(attach.targets[0]!);
      const named=field?.name==="__index"?owners.get(field.owner):undefined;
      if(!named||named.writes.length||named.reads[0]?.statement!==attach||named.declaration.kind!=="local")continue;
      outer=named.declaration;placeholder=true;
    }else if(attach.kind==="local")outer=attach;
    if(outer?.kind!=="local"||outer.names.length!==1||outer.values.length!==1)continue;
    const outerAt=ss.indexOf(outer);
    if(outerAt<0||placeholder&&ss[outerAt+1]!==attach)continue;
    const outerTable=outer.values[0];
    if(outerTable?.kind!=="table"||outerTable.templateKeys?.length!==1||outerTable.templateKeys[0]!=="__index"||
      outerTable.fields.length!==1||(outerTable.fields[0]?.name??keyOf(outerTable.fields[0]?.key))!=="__index")continue;
    const fieldValue=outerTable.fields[0]!.value;
    if(placeholder?(fieldValue.kind!=="literal"||fieldValue.value!==0):fieldValue!==tail.node)continue;
    const site=outerTable.nativeTableSite,base=table.nativeTableSite;
    if(!site||site.ownerProtoId!==base.ownerProtoId||site.register===base.register)continue;
    const p=raw.prototypes[site.ownerProtoId],np=normalized.prototypes[site.ownerProtoId];
    if(!p||!np)continue;
    const original=(pc:number)=>{const row=np.instructions.find(i=>i.pc===pc);return row?.originalPc??row?.pc;};
    const start=p.instructions.findIndex(i=>i.pc===site.pc);
    if(start<0)continue;
    const [makeOuter,loadOuterKey,makeInner]=p.instructions.slice(start,start+3);
    const str=(i:number)=>{const k=p.constants[i];return k?.kind==="string"?k.value:undefined;};
    const outerKeys=makeOuter&&p.constants[makeOuter.d],innerKeys=makeInner&&p.constants[makeInner.d];
    if(makeOuter?.opcode!==Opcode.DUPTABLE||makeOuter.a!==site.register||
      outerKeys?.kind!=="table"||outerKeys.keys.length!==1||str(outerKeys.keys[0]!)!=="__index"||
      loadOuterKey?.opcode!==Opcode.LOADK||str(loadOuterKey.d)!=="__index"||
      loadOuterKey.a===site.register||loadOuterKey.a===base.register||
      makeInner?.opcode!==Opcode.DUPTABLE||makeInner.pc!==base.pc||makeInner.a!==base.register||
      innerKeys?.kind!=="table"||innerKeys.keys.length!==table.fields.length+b.reads.length-1)continue;
    let cursor=start+3;
    const output:TableField[]=[];
    const rawStore=(load:typeof p.instructions[number]|undefined,producer:typeof p.instructions[number]|undefined,
      store:typeof p.instructions[number]|undefined,name:string)=>load?.opcode===Opcode.LOADK&&str(load.d)===name&&
      !([loadOuterKey.a,site.register,base.register].includes(load.a))&&producer!==undefined&&
      producer.jumpTarget===undefined&&!([loadOuterKey.a,site.register,base.register,load.a].includes(producer.a))&&
      store?.opcode===Opcode.SETTABLE&&store.a===producer.a&&store.b===base.register&&store.c===load.a;
    for(const f of table.fields){
      const [load,prod,store]=p.instructions.slice(cursor,cursor+3);
      const name=f.name??keyOf(f.key),c=prod?.opcode===Opcode.LOADK?p.constants[prod.d]:undefined;
      const literal=prod?.opcode===Opcode.LOADB&&prod.c===0?prod.b!==0:prod?.opcode===Opcode.LOADN?prod.d:
        c?.kind==="string"||c?.kind==="number"||c?.kind==="boolean"?c.value:undefined;
      if(!name||str(innerKeys.keys[output.length]!)!==name||!rawStore(load,prod,store,name)||
        f.value.kind!=="literal"||!Object.is(f.value.value,literal))break;
      output.push({name,value:f.value});
      cursor+=3;
    }
    if(output.length!==table.fields.length)continue;
    const group=new Set<Statement>([inner,outer,attach]);
    for(const r of b.reads.slice(0,-1)){
      const store=r.statement;
      if(store.kind!=="assign"||store.targets.length!==1||store.values.length!==1)break;
      const target=member(store.targets[0]!),name=target?.name;
      const value=store.values[0]!,fnOwner=owners.get(value),fn=fnOwner?.declaration;
      if(!name||str(innerKeys.keys[output.length]!)!==name||target.owner!==r.node||
        !fnOwner||fnOwner.scope!==b.scope||fnOwner.captured||fnOwner.writes.length||fnOwner.reads.length!==1||
        fn?.kind!=="function-decl"||!fn.local||fn.creationSite?.ownerProtoId!==p.id)break;
      const [load,closure,writer]=p.instructions.slice(cursor,cursor+3);
      const child=closure?.opcode===Opcode.NEWCLOSURE?raw.prototypes[p.childProtoIds[closure.d]??-1]:undefined;
      if(!closure||!rawStore(load,closure,writer,name)||closure.pc!==original(fn.creationSite.pc)||
        child?.numUpvalues!==0||child.numParams!==fn.params.length||child.debugName!==name||
        p.locals.some(l=>l.register===closure.a&&l.startPc<=writer!.pc&&l.endPc>closure.pc))break;
      const {kind:_,local:__,name:___,...detail}=fn as FunctionDeclaration;
      output.push({name,value:{...detail,kind:"function-expr",debugName:name}});
      group.add(store);group.add(fn);
      cursor+=3;
    }
    if(output.length!==innerKeys.keys.length)continue;
    const switchTable=p.instructions[cursor];
    if(switchTable?.opcode!==Opcode.SETTABLE||switchTable.a!==base.register||
      switchTable.b!==site.register||switchTable.c!==loadOuterKey.a||
      p.locals.some(l=>l.register===base.register&&l.startPc<=switchTable.pc&&l.endPc>makeInner.pc)||
      p.instructions.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>makeOuter.pc&&i.jumpTarget<=switchTable.pc))continue;
    const last=outerAt+(placeholder?1:0), first=last-group.size+1;
    if(first<0||ss.slice(first,last+1).some(s=>!group.has(s)))continue;
    ss.splice(first,group.size,{...outer,values:[{...outerTable,fields:[{name:"__index",
      value:{...table,fields:output}}]}]});
  }
  return ast;
}
