import type {Chunk,Statement} from "../ast/Ast.js";
import {forEachIdentifier} from "../ast/AstWalk.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";

/** A fully constant record and a no-capture closure can be printed in
 * first-use order. Restore the physical allocation order when the exact
 * packets are adjacent and no lexical name is newly visible in the closure. */
export function recoverNativeRecordClosureOrder(ast:Chunk,mod:BytecodeModule):Chunk{
  const p=mod.prototypes[mod.mainProtoId],raw=p&&normalizationSource(p);
  if(!p||!raw?.lineInfo||raw.instructions.length>20000)return ast;
  const ops=raw.instructions,positions=new Map(ops.map((i,n)=>[i.pc,n])),original=new Map(p.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
  const targets=new Set(ops.flatMap(i=>i.jumpTarget===undefined?[]:[i.jumpTarget]));
  function exact(s:Statement|undefined){
    if(s?.kind!=="local"||s.names.length!==1||s.values.length!==1||s.types?.some(Boolean))return;
    const t=s.values[0];
    if(t?.kind!=="table"||t.allocationSite?.ownerProtoId!==p!.id||!t.fields.length||t.fields.length>20)return;
    const at=positions.get(original.get(t.allocationSite.pc)??-1);
    const op=at===undefined?undefined:ops[at],constant=op&&raw!.constants[op.d];
    if(at===undefined||op?.opcode!==Opcode.DUPTABLE||op.a!==t.allocationSite.register||constant?.kind!=="tableWithConstants")return;
    const list=new Map<string,unknown>();
    for(const item of constant.entries){
      const key=raw!.constants[item.key],value=raw!.constants[item.value];
      if(key?.kind!=="string"||!value||value.kind!=="number"&&value.kind!=="boolean"&&value.kind!=="string"||
         typeof value.value==="number"&&!Number.isFinite(value.value))return;
      list.set(key.value,value.value);
    }
    if(list.size!==t.fields.length||new Set(t.fields.map(f=>f.name)).size!==t.fields.length||
      !t.fields.every(f=>!f.list&&!f.key&&f.name!==undefined&&list.has(f.name)&&f.value.kind==="literal"&&Object.is(f.value.value,list.get(f.name))))return;
    return {s,at};
  }
  const out:Statement[]=[];
  const rows=ast.body.statements;
  let count=0;
  for(let i=0;i<rows.length;i++){
    const f=rows[i]!,loc=f.kind==="function-decl"&&f.local&&f.creationSite?.ownerProtoId===p.id?f.creationSite:undefined;
    if(!loc||f.kind!=="function-decl"||f.closureIdentity?.captureCount!==0||count>=18){out.push(f);continue;}
    const site=positions.get(original.get(loc.pc)??-1);
    if(site===undefined||ops[site]?.opcode!==Opcode.DUPCLOSURE||targets.has(ops[site]!.pc)){out.push(f);continue;}
    const group:NonNullable<ReturnType<typeof exact>>[]=[];
    for(let n=1;n<=4;n++){
      const item=exact(rows[i+n]);
      if(!item||targets.has(ops[item.at]!.pc)||item.at>=site||site-item.at>4||
         group.length&&item.at!==group.at(-1)!.at+1)break;
      group.push(item);
    }
    if(!group.length||group.at(-1)!.at+1!==site){out.push(f);continue;}
    const names=new Set(group.map(t=>t.s.names[0]!));
    let collides=names.has(f.name);
    forEachIdentifier(f,n=>{if(names.has(n))collides=true;});
    if(collides||names.size!==group.length){out.push(f);continue;}
    out.push(...group.map(t=>t.s),f);i+=group.length;count++;
  }
  return count?{...ast,body:{...ast.body,statements:out}}:ast;
}
