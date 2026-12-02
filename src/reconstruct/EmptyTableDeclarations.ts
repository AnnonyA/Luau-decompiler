import {analyzeBindings} from "../analysis/Bindings.js";
import type {Chunk,Literal,LocalDeclaration} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule,type Prototype} from "../decode/Prototype.js";

function literalLoad(p:Prototype,i:Prototype["instructions"][number],expr:Literal):boolean{
  if(i.jumpTarget!==undefined||i.uses.length||i.defs.length!==1)return false;
  if(i.opcode===Opcode.LOADNIL)return expr.value===null;
  if(i.opcode===Opcode.LOADN)return Object.is(expr.value,i.d);
  if(i.opcode===Opcode.LOADB)return i.c===0&&expr.value===(i.b!==0);
  if(i.opcode!==Opcode.LOADK&&i.opcode!==Opcode.LOADKX)return false;
  const k=p.constants[i.constantIndex??-1];
  return (k?.kind==="string"||k?.kind==="number"||k?.kind==="boolean")&&Object.is(k.value,expr.value);
}

const single=(s:unknown):s is LocalDeclaration=>{
  const local=s as LocalDeclaration|undefined;
  return local?.kind==="local"&&local.names.length===1&&local.values.length===1;
};

/** Recover a parallel empty-table/scalar declaration packet. Pending tables
 * may be flushed after the scalar despite an earlier native allocation.
 * Only adjacent independent initializers with physically consecutive
 * destinations can be joined. The native allocation order wins. */
export function recoverEmptyTableDeclarations(ast:Chunk,module:BytecodeModule):Chunk{
  const {bindings}=analyzeBindings(ast.body);
  const decl=new Map(bindings.filter(b=>single(b.declaration)).map(b=>[b.declaration,b]));
  const cache=new Map<number,ReturnType<typeof mapProto>>();
  function mapProto(id:number){
    const proto=module.prototypes[id],raw=proto&&normalizationSource(proto);
    if(!raw?.lineInfo||!proto||raw.instructions.length>30_000)return;
    const rawIndices=new Map(raw.instructions.map((i,index)=>[i.pc,index]));
    const norm=new Map(proto.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
    const targets=new Set(raw.instructions.flatMap(i=>i.jumpTarget===undefined?[]:[i.jumpTarget]));
    return {raw,rawIndices,norm,targets};
  }
  const body=rewriteBlocks(ast.body,block=>{
    let changed=false;
    const rows:typeof block.statements=[];
    for(let index=0;index<block.statements.length;index++){
      const a=block.statements[index]!,b=block.statements[index+1];
      if(!single(a)||!single(b)||a.names[0]===b.names[0]){rows.push(a);continue;}
      const t=a.values[0]!.kind==="table"?a:b,s=t===a?b:a;
      const table=t.values[0]!,scalar=s.values[0]!,def=s.definition;
      if(table.kind!=="table"||table.fields.length||table.templateKeys||table.exactRecord||
         scalar.kind!=="literal"||!table.allocationSite||!def||def.prototypeId!==table.allocationSite.ownerProtoId||
         !decl.get(s)?.reads.length||!decl.get(t)?.reads.length){
        rows.push(a);continue;
      }
      if(!cache.has(def.prototypeId))cache.set(def.prototypeId,mapProto(def.prototypeId));
      const info=cache.get(def.prototypeId),allocation=table.allocationSite;
      const tp=info?.rawIndices.get(info.norm.get(allocation.pc)??-1), sp=info?.rawIndices.get(def.pc);
      if(!info||tp===undefined||sp===undefined||Math.abs(tp-sp)!==1){rows.push(a);continue;}
      const {raw,targets}=info,T=raw.instructions[tp]!,S=raw.instructions[sp]!,tableFirst=tp<sp;
      const first=tableFirst?T:S,last=tableFirst?S:T;
      const line=lineAt(raw,first.pc);
      if(T.opcode!==Opcode.NEWTABLE||T.a!==allocation.register||T.b!==0||T.aux!==0||
         S.a!==def.register||last.a!==first.a+1||!line||lineAt(raw,last.pc)!==line||
         targets.has(last.pc)||!literalLoad(raw,S,scalar)){
        rows.push(a);continue;
      }
      const after=last.pc+last.width;
      if(raw.locals.length){
        const tLocal=raw.locals.find(l=>l.register===T.a&&l.startPc===after);
        const sLocal=raw.locals.find(l=>l.register===S.a&&l.startPc===after);
        if(!tLocal||!sLocal||tLocal.endPc!==sLocal.endPc||sLocal.endPc<=after||
           def.debugName&&def.debugName!==sLocal.name){rows.push(a);continue;}
      }else{
        // With no local table, neither a third producer on this line nor
        // repeated source lines can be used to guess a wider declaration.
        const earlier=raw.instructions[Math.min(tp,sp)-1],later=raw.instructions[Math.max(tp,sp)+1];
        if(earlier&&earlier.opcode!==Opcode.PREPVARARGS&&lineAt(raw,earlier.pc)===line||
           later&&lineAt(raw,later.pc)===line){rows.push(a);continue;}
      }
      const ordered=tableFirst?[t,s]:[s,t];
      rows.push({kind:"local",names:ordered.map(row=>row.names[0]!),values:ordered.map(row=>row.values[0]!),
        ...(ordered.some(row=>row.types?.[0])?{types:ordered.map(row=>row.types?.[0])}:{})});
      index++;changed=true;
    }
    return changed?{...block,statements:rows}:block;
  });
  return body===ast.body?ast:{...ast,body};
}
