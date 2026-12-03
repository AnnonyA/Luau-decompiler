import {analyzeBindings} from "../analysis/Bindings.js";
import type {Chunk,Expression,FunctionDeclaration,TableField} from "../ast/Ast.js";
import {Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";

type Table=Extract<Expression,{kind:"table"}>;
/** Restore two nested native template allocations split into an artificial,
 * unobserved method table and one outer __index record. */
export function recoverNativeIndexRecordFold(ast:Chunk,normalized:BytecodeModule,raw:BytecodeModule):Chunk {
  if(!raw.prototypes.some(p=>p.constants.some(c=>c.kind==="string"&&c.value==="__index")))return ast;
  const {bindings}=analyzeBindings(ast.body);
  for(const b of bindings){
    const inner=b.declaration, body=b.scope.statements;
    if(inner.kind!=="local"||inner.names.length!==1||inner.values.length!==1||
      inner.definition?.debugName||inner.debugDeclaration||inner.types?.some(Boolean)||
      b.captured||b.writes.length||b.reads.length<2||b.reads.length>9)continue;
    const nested=inner.values[0], tail=b.reads.at(-1);
    const outer=tail?.statement;
    if(!tail||nested?.kind!=="table"||outer?.kind!=="local"||outer.names.length!==1||outer.values.length!==1||
      tail.scope!==b.scope||tail.declarationRoot)continue;
    const root=outer.values[0];
    if(root?.kind!=="table"||root.fields.length!==1||
      root.fields[0]?.name!=="__index"||root.fields[0].value!==tail.node)continue;
    const sites=[root.nativeTableSite,nested.nativeTableSite];
    const [out,inset]=sites;
    if(!out||!inset||out.ownerProtoId!==inset.ownerProtoId||out.register===inset.register)continue;
    const p=raw.prototypes[out.ownerProtoId],np=normalized.prototypes[out.ownerProtoId];
    if(!p||!np)continue;
    const pc=(n:number)=>{const i=np.instructions.find(i=>i.pc===n);return i?.originalPc??i?.pc;};
    const from=p.instructions.findIndex(i=>i.pc===out.pc);
    const allocation=p.instructions[from], privateAllocation=p.instructions[from+1];
    if(!allocation||allocation.opcode!==Opcode.DUPTABLE||allocation.a!==out.register||
      privateAllocation?.opcode!==Opcode.DUPTABLE||privateAllocation.pc!==inset.pc||privateAllocation.a!==inset.register)continue;
    const nativeRoot=p.constants[allocation.d], nativePrivate=p.constants[privateAllocation.d];
    if(nativeRoot?.kind!=="table"||nativeRoot.keys.length!==1||
      p.constants[nativeRoot.keys[0]!]?.kind!=="string"||nativePrivate?.kind!=="tableWithConstants"||
      nativePrivate.entries.length!==nested.fields.length+b.reads.length-1)continue;
    const nativeKey=(i:number)=>{const k=p.constants[nativePrivate.entries[i]!.key];return k?.kind==="string"?k.value:undefined;};
    if(nested.fields.some((f,i)=>{
      const value=f.value, original=p.constants[nativePrivate.entries[i]!.value];
      return !f.name||f.key||f.name!==nativeKey(i)||value.kind!=="literal"||
        original?.kind!=="boolean"&&original?.kind!=="number"&&original?.kind!=="string"||
        !Object.is(original.value,value.value);
    }))continue;
    const first=body.indexOf(inner), end=body.indexOf(outer);
    if(first<0||end-first!==b.reads.length)continue;
    const result:TableField[]=[...nested.fields];
    const occupied=new Set(result.map(f=>f.name));
    let cursor=from+2;
    for(let j=0;j<b.reads.length-1;j++){
      const r=b.reads[j]!, fn=r.statement;
      if(fn.kind!=="function-decl"||fn.local||!r.declarationRoot||r.scope!==b.scope||
        body[first+j+1]!==fn||fn.creationSite?.ownerProtoId!==p.id)break;
      const parent=fn.name.slice(0,b.name.length),sep=fn.name[b.name.length],label=fn.name.slice(b.name.length+1);
      const fieldIndex=nested.fields.length+j;
      if(parent!==b.name||sep!==":"&&sep!=="."||!label||occupied.has(label)||sep===":"&&fn.params.includes("self")||
        nativeKey(fieldIndex)!==label||nativePrivate.entries[fieldIndex]!.value!==-1)break;
      const native=p.instructions[cursor];
      if(!native||native.pc!==pc(fn.creationSite.pc)||native.opcode!==Opcode.DUPCLOSURE&&native.opcode!==Opcode.NEWCLOSURE)break;
      const cache=p.constants[native.d],childId=native.opcode===Opcode.NEWCLOSURE?p.childProtoIds[native.d]:
        cache?.kind==="closure"?cache.protoId:undefined;
      const child=childId===undefined?undefined:raw.prototypes[childId], store=p.instructions[cursor+1];
      const member=store?.constantIndex===undefined?undefined:p.constants[store.constantIndex];
      if(child?.numUpvalues!==0||child.debugName!==label||child.numParams!==fn.params.length+(sep===":"?1:0)||
        store?.opcode!==Opcode.SETTABLEKS||store.a!==native.a||store.b!==inset.register||
        member?.kind!=="string"||member.value!==label)break;
      const {kind:_,local:__,name:___,...detail}=fn as FunctionDeclaration;
      result.push({name:label,value:{...detail,kind:"function-expr",debugName:label,
        params:sep===":"?["self",...fn.params]:fn.params,
        paramTypes:sep===":"&&fn.paramTypes?[undefined,...fn.paramTypes]:fn.paramTypes}});
      occupied.add(label);
      cursor+=2;
    }
    if(cursor!==from+2+(b.reads.length-1)*2)continue;
    const attach=p.instructions[cursor], key=attach?.constantIndex===undefined?undefined:p.constants[attach.constantIndex];
    if(attach?.opcode!==Opcode.SETTABLEKS||attach.a!==inset.register||attach.b!==out.register||
      key?.kind!=="string"||key.value!=="__index"||
      p.locals.some(l=>l.register===inset.register&&l.startPc<=attach.pc&&l.endPc>privateAllocation.pc)||
      p.instructions.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>allocation.pc&&i.jumpTarget<=attach.pc))continue;
    body.splice(first,end-first+1,{...outer,values:[{...root,fields:[{...root.fields[0],value:{...nested,fields:result}}]} as Table]});
  }
  return ast;
}
