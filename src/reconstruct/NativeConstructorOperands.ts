import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {countIdentifier,rewriteBlocks} from "../ast/AstWalk.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {Opcode} from "../decode/Opcode.js";
import type {DecodedInstruction} from "../decode/DecodedInstruction.js";
import type {BytecodeModule,Prototype} from "../decode/Prototype.js";

const transparent=(value:Expression):Expression=>value.kind==="paren"?transparent(value.expression):value;
const call=(value:Expression)=>{
  const e=transparent(value);
  return e.kind==="call"||e.kind==="method-call"?e:undefined;
};
const setup=new Set([Opcode.GETGLOBAL,Opcode.GETIMPORT,Opcode.GETUPVAL,Opcode.MOVE,
  Opcode.LOADNIL,Opcode.LOADB,Opcode.LOADN,Opcode.LOADK,Opcode.LOADKX,Opcode.NAMECALL,Opcode.CALL]);

type Lane={slot:number;begin:number;end:number;key?:string|number};
function literalOf(raw:Prototype,op:DecodedInstruction):string|number|boolean|bigint|null|undefined{
  const k=raw.constants[op.constantIndex??-1];
  return op.opcode===Opcode.LOADNIL?null:op.opcode===Opcode.LOADN?op.d:
    op.opcode===Opcode.LOADB&&op.c===0?(op.b===1?true:op.b===0?false:undefined):
    op.opcode===Opcode.LOADK||op.opcode===Opcode.LOADKX?k?.kind==="nil"?null:k&&"value" in k?k.value:undefined:
    undefined;
}

/** Reconstruct the physical store lanes of a small closed mixed packet.
 * Rows are in their original constructor order; only constant owned keys
 * and one forward SETLIST offset chain are in scope. */
function closedLanes(raw:Prototype,first:number,register:number,count:number,targets:Set<number>):{lanes:Lane[];last:number;commits:Set<number>}|undefined{
  const ops=raw.instructions,lanes:Lane[]=[],commits=new Set<number>();
  if(count>36)return;
  let begin=first+1,offset=1;
  for(let i=first+1;i<ops.length&&i-first<=220;i++){
    const op=ops[i]!;
    if(targets.has(op.pc)||op.jumpTarget!==undefined||op.defs.includes(register))return;
    if(op.opcode===Opcode.SETLIST){
      if(op.a!==register||op.c<2||op.c>17||op.aux!==offset)return;
      for(let j=0;j<op.c-1;j++)lanes.push({slot:op.b+j,begin,end:i});
      offset+=op.c-1;
    }else if(op.opcode===Opcode.SETTABLEN||op.opcode===Opcode.SETTABLEKS||op.opcode===Opcode.SETTABLE){
      if(op.b!==register||op.a===register)return;
      let key:string|number|undefined;
      if(op.opcode===Opcode.SETTABLEN)key=op.c+1;
      else if(op.opcode===Opcode.SETTABLEKS){
        const k=raw.constants[op.constantIndex??-1];
        if(k?.kind==="string")key=k.value;
      }else{
        let at=i-1;
        while(at>=begin&&!ops[at]!.defs.includes(op.c))at--;
        const k=at>=begin?literalOf(raw,ops[at]!):undefined;
        if(typeof k==="string"||typeof k==="number"&&Number.isFinite(k))key=k;
      }
      if(key===undefined)return;
      lanes.push({slot:op.a,begin,end:i,key});
    }else{
      if(!setup.has(op.opcode)||op.uses.includes(register)||op.opcode===Opcode.CALL&&op.b===0)return;
      continue;
    }
    commits.add(i);begin=i+1;
    if(lanes.length>count)return;
    if(lanes.length===count)return {lanes,last:i,commits};
  }
}

/** Restore a proven fixed first SETLIST packet whose original staging is
 * already a linear sequence of scalar call values. The allocation predates
 * all of them and remains private until the native push; any later keyed
 * fields and open tails are deliberately outside this rewrite. */
export function recoverNativeConstructorOperands(ast:Chunk,module:BytecodeModule):Chunk{
  const {bindings}=analyzeBindings(ast.body);
  const byRead=new Map<Expression,LexicalBinding|null>();
  for(const b of bindings)for(const ref of b.reads)
    byRead.set(ref.node,byRead.has(ref.node)?null:b);
  const cache=new Map<number,ReturnType<typeof evidence>>();
  function evidence(id:number){
    const norm=module.prototypes[id],raw=norm&&normalizationSource(norm);
    if(!norm||!raw?.lineInfo||raw.instructions.length>20_000)return;
    const index=new Map(raw.instructions.map((op,i)=>[op.pc,i]));
    const targets=new Set(raw.instructions.flatMap(op=>op.jumpTarget===undefined?[]:[op.jumpTarget]));
    const physical=new Map(norm.instructions.map(op=>[op.pc,index.get(op.originalPc??op.pc)]));
    return {raw,targets,physical};
  }
  let fuel=32_000;
  const body=rewriteBlocks(ast.body,b=>{
    const output:Statement[]=[];
    let changed=false;
    for(const statement of b.statements){
      if(--fuel<0||statement.kind!=="local"||statement.names.length!==1||statement.values.length!==1){
        output.push(statement);continue;
      }
      const table=statement.values[0]!;
      if(table.kind!=="table"||!table.allocationSite||!output.length||table.fields.length<2||
         table.fields.length>128||table.closedEmpty){output.push(statement);continue;}
      const {ownerProtoId,pc,register}=table.allocationSite;
      if(!cache.has(ownerProtoId))cache.set(ownerProtoId,evidence(ownerProtoId));
      const proof=cache.get(ownerProtoId),first=proof?.physical.get(pc);
      if(!proof||first===undefined){output.push(statement);continue;}
      const ops=proof.raw.instructions,alloc=ops[first]!;
      if(alloc.opcode!==Opcode.NEWTABLE||alloc.a!==register){output.push(statement);continue;}
      let insert=first+1;
      while(insert<ops.length&&insert-first<=220&&setup.has(ops[insert]!.opcode))insert++;
      const flush=ops[insert];
      if(!flush||flush.opcode!==Opcode.SETLIST||flush.a!==register||flush.aux!==1||
         flush.c<3||flush.c>17||insert-first>220||flush.c-1>table.fields.length||
         proof.targets.has(flush.pc)){
        output.push(statement);continue;
      }
      const whole=closedLanes(proof.raw,first,register,table.fields.length,proof.targets);
      const lanes=whole?.lanes??Array.from({length:flush.c-1},(_,i)=>({slot:flush.b+i,begin:first+1,end:insert}));
      const end=whole?.last??insert,commits=whole?.commits??new Set([insert]);
      const fields=[...table.fields],selected=new Set<Statement>(),calls=new Set<number>(),outputs=new Set<number>();
      const aliases=new Map<Statement,Expression>(),usedAliases=new Set<Statement>();
      if(whole)for(const field of fields){
        const ref=byRead.get(field.value),row=ref?.declaration;
        if(!ref||row?.kind!=="local"||row.definition||row.debugDeclaration||row.names.length!==1||
           row.values.length!==1||ref.scope!==b||ref.captured||ref.writes.length||ref.reads.length!==1)continue;
        const value=row.values[0]!,outer=byRead.get(value);
        if(value.kind==="identifier"&&outer?.scope===b&&!outer.captured&&!outer.writes.length&&outer.reads.length===1)
          aliases.set(row,value);
      }
      let cursor=output.length-1,limit=end,ok=true;
      // The existing scheduler may print a post-constructor call before
      // materializing a closed table even though all its field effects
      // already ran. The raw CALL is the witness for its true position.
      const after:Statement[]=[];
      if(whole){
        let upper=end+66;
        while(cursor>=0&&after.length<3){
          const row=output[cursor]!;
          if(row.kind!=="expression-stmt"||countIdentifier(row.expression,statement.names[0]!)!==0)break;
          const ev=call(row.expression)?.evaluation;
          const i=ev?.ownerProtoId===ownerProtoId?proof.physical.get(ev.pc):undefined;
          const op=i===undefined?undefined:ops[i];
          if(i===undefined||i<=end||i>=upper||op?.opcode!==Opcode.CALL||op.c!==1)break;
          after.unshift(row);cursor--;upper=i;
        }
      }
      const dropAliases=()=>{
        while(cursor>=0&&aliases.has(output[cursor]!))selected.add(output[cursor--]!);
      };
      for(let i=lanes.length-1;i>=0;i--){
        const field=fields[i]!,lane:Lane=lanes[i]!,slot=lane.slot;
        const actualKey=field.name??(field.key?.kind==="literal"&&!field.list?field.key.value:undefined);
        if(!Object.is(actualKey,lane.key)||field.key!==undefined&&!field.list&&field.key.kind!=="literal"){ok=false;break;}
        limit=Math.min(limit,lane.end);
        dropAliases();
        const original=byRead.get(field.value)?.declaration as Statement|undefined;
        const alias=original&&aliases.get(original);
        if(alias&&original)usedAliases.add(original);
        const value=alias??field.value,ref=byRead.get(value),previous=output[cursor];
        const owns=previous?.kind==="local"&&ref?.declaration===previous&&ref.scope===b&&
          previous.names.length===1&&previous.values.length===1&&!previous.debugDeclaration&&
          !previous.definition?.debugName&&!ref.captured&&!ref.writes.length&&ref.reads.length===1;
        const expression=owns?previous.values[0]!:value;
        const scalar=transparent(expression);
        if(!owns&&scalar.kind==="literal"){
          let at=limit-1;
          while(at>=lane.begin&&!ops[at]!.defs.includes(slot))at--;
          const load=at>=lane.begin?ops[at]:undefined;
          if(!load){ok=false;break;}
          const v=literalOf(proof.raw,load);
          if(v===undefined||!Object.is(v,scalar.value)){ok=false;break;}
          outputs.add(load.pc);limit=at;continue;
        }
        const c=call(expression),site=c?.evaluation;
        const pos=site?.ownerProtoId===ownerProtoId?proof.physical.get(site.pc):undefined;
        const native=pos===undefined?undefined:ops[pos];
        const bridge=pos===undefined?undefined:ops[pos+1];
        const exactly=!!native&&native.a===slot;
        if(!c||c.open||!native||pos===undefined||pos<lane.begin||pos>=limit||
           native.opcode!==Opcode.CALL||native.c!==2||!exactly&&
           (!whole||pos+1>=limit||bridge?.opcode!==Opcode.MOVE||bridge.a!==slot||bridge.b!==native.a)){
          ok=false;break;
        }
        if(owns&&previous.kind==="local"){
          const def=previous.definition;
          if(!def&&!whole||def&&(def.prototypeId!==ownerProtoId||def.register!==native.a||proof.physical.get(def.pc)!==pos)){
            ok=false;break;
          }
          const scalar=i===table.fields.length-1&&lane.key===undefined&&expression.kind!=="paren"?
            {kind:"paren",expression} as const:expression;
          fields[i]={...field,value:scalar};
          selected.add(previous);cursor--;
        }
        else if(alias){ok=false;break;}
        calls.add(native.pc);outputs.add(exactly?native.pc:bridge!.pc);limit=pos;
      }
      if(!ok||!selected.size||[...usedAliases].some(row=>!selected.has(row))){output.push(statement);continue;}
      const finalized=new Set<number>();
      for(let i=first+1;i<end;i++){
        if(commits.has(i)){finalized.clear();continue;}
        const op=ops[i]!;
        if(proof.targets.has(op.pc)||op.jumpTarget!==undefined||op.uses.includes(register)||op.defs.includes(register)||
           op.opcode===Opcode.CALL&&(!calls.has(op.pc)||op.b===0)||
           op.defs.some(r=>finalized.has(r))){
          ok=false;break;
        }
        if(outputs.has(op.pc))finalized.add(op.a);
      }
      if(!ok){output.push(statement);continue;}
      output.length-=selected.size+after.length;
      output.push({...statement,values:[{...table,fields}]},...after);
      changed=true;
    }
    return changed?{...b,statements:output}:b;
  });
  return ast.body===body?ast:{...ast,body};
}
