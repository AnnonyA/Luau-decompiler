import { decodeCodeStream, type DecodedInstruction } from "./DecodedInstruction.js";
import { successors } from "./InstructionEdges.js";
import { CaptureType, encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

const isTruth=(o:Opcode)=>o===Opcode.JUMPIF||o===Opcode.JUMPIFNOT;
const kills=new Set([Opcode.MOVE,Opcode.LOADN,Opcode.LOADNIL,Opcode.LOADB,Opcode.LOADK,Opcode.LOADKX,
  Opcode.GETTABLE,Opcode.GETTABLEN,Opcode.GETTABLEKS,Opcode.GETIMPORT,Opcode.GETGLOBAL,Opcode.NEWTABLE,
  Opcode.ADD,Opcode.ADDK,Opcode.SUB,Opcode.SUBK,Opcode.MUL,Opcode.MULK]);
const deadOps=new Set([...kills,Opcode.NOP,Opcode.ADD,Opcode.ADDK,Opcode.SUB,Opcode.SUBK,Opcode.MUL,Opcode.MULK,
  Opcode.MINUS,Opcode.LENGTH,Opcode.GETVARARGS,Opcode.JUMP,Opcode.JUMPBACK,Opcode.JUMPIF,Opcode.JUMPIFNOT,Opcode.JUMPIFNOTEQ,Opcode.JUMPIFNOTLT,
  Opcode.JUMPIFEQ,Opcode.JUMPXEQKN,Opcode.NEWCLOSURE,Opcode.CAPTURE,Opcode.CLOSEUPVALS,
  Opcode.SETTABLE,Opcode.SETTABLEN,Opcode.SETTABLEKS,Opcode.RETURN,Opcode.CALL,Opcode.SETLIST]);
/** Recover the first entry into a while whose bound is materialized on two
 * truth lanes. Both lanes must use the same literal and both added scratch
 * writes must be unobservable before the original program overwrites them. */
export function shareDuplicatedBoundWhileEntry(proto: Prototype): Prototype {
 const ops=proto.instructions;
 if(proto.locals.length||proto.feedback.length||ops.length>3000||
   !ops.some(i=>i.opcode===Opcode.JUMPIFNOTLT))return proto;
 const pc=new Map(ops.map((i,n)=>[i.pc,n]));
 const at=(p:number|undefined)=>p===undefined?undefined:ops[pc.get(p)??-1];
 const next=(i:DecodedInstruction)=>at(i.pc+i.width);
 const pins=ops.flatMap(i=>i.jumpTarget!==undefined&&(isFastCall(i.opcode)||i.opcode===Opcode.FINCONSTRUCT||i.opcode===Opcode.LOADB)?
   [[i.pc,i.jumpTarget] as const]:[]);
 const pinned=(c:number)=>pins.some(([l,r])=>l<=c&&c<=r);
 const targets=new Set(ops.flatMap(i=>i.jumpTarget===undefined?[]:[i.jumpTarget]));
 const refs=new Set(ops.flatMap(i=>i.capture?.type===CaptureType.REF?[i.capture.source]:[]));
 const scalar=(i:DecodedInstruction|undefined)=>{
   if(i?.opcode===Opcode.LOADN)return i.d;
   if(i?.opcode!==Opcode.LOADK&&i?.opcode!==Opcode.LOADKX)return;
   const k=proto.constants[i.constantIndex??-1];
   return k?.kind==="number"&&Number.isFinite(k.value)?k.value:undefined;
 };
 function dead(start:number,r:number):boolean {
   if(refs.has(r))return false;
   const todo:[number,Map<number,boolean>][]=[[start,new Map()]], seen=new Set<string>();
   const afterOpenVarargs=(i:DecodedInstruction)=>{
     const producer=ops[(pc.get(i.pc)??0)-1];
     // With no intervening entry, slots at/above the vararg base are
     // either supplied by this producer or outside the actual stack top.
     return producer?.opcode===Opcode.GETVARARGS&&producer.b===0&&
       producer.pc+producer.width===i.pc&&!targets.has(i.pc)&&
       producer.a>=i.a+1&&producer.a<=r&&!pinned(producer.pc)&&!pinned(i.pc);
   };
   while(todo.length){
     const [pos,facts]=todo.pop()!, i=at(pos);
     const key=pos+":"+JSON.stringify([...facts].sort((a,b)=>a[0]-b[0]));
     if(seen.has(key))continue;
     seen.add(key);
     if(!i||seen.size>240||facts.size>12||!deadOps.has(i.opcode)||i.uses.includes(r)||isFastCall(i.opcode)||
       i.opcode===Opcode.NATIVECALL||i.opcode===Opcode.FINCONSTRUCT||
       (i.call?.argumentCount==="multret"&&r>i.a&&!afterOpenVarargs(i))||
       (i.opcode===Opcode.SETLIST&&i.c===0&&r>=i.b)||
       (i.opcode===Opcode.RETURN&&i.b===0&&r>=i.a))return false;
     if(kills.has(i.opcode)&&i.a===r&&i.defs.includes(r))continue;
     if(i.opcode===Opcode.RETURN)continue;
     const out=new Map(facts);
     for(const slot of i.defs)out.delete(slot);
     // A regular CALL also reuses the caller's tail for its frame.
     // No branch proof may depend on a truth value surviving that reuse.
     if(i.call||i.opcode===Opcode.GETVARARGS&&i.b===0)
       for(const slot of out.keys())if(slot>=i.a)out.delete(slot);
     const lit=proto.constants[i.constantIndex??-1];
     const k=i.opcode===Opcode.MOVE?facts.get(i.b):i.opcode===Opcode.LOADB?i.b!==0:
       i.opcode===Opcode.LOADNIL?false:i.opcode===Opcode.LOADN?true:
       i.opcode===Opcode.LOADK||i.opcode===Opcode.LOADKX?
        lit?.kind==="nil"?false:lit?.kind==="boolean"?lit.value:lit?true:undefined:undefined;
     if(k!==undefined&&!refs.has(i.a))out.set(i.a,k);
     if(isTruth(i.opcode)){
       const known=out.get(i.a);
       for(const value of known===undefined?[false,true]:[known]){
         const p=value===(i.opcode===Opcode.JUMPIF)?i.jumpTarget:next(i)?.pc;
         if(p===undefined)return false;
         const n=new Map(out);
         if(!refs.has(i.a))n.set(i.a,value);
         todo.push([p,n]);
       }
     }else{
       const ns=successors(i,next(i)?.pc);
       if(!ns.length)return false;
       for(const p of ns)todo.push([p,out]);
     }
   }
   return true;
 }
 for(const [n,choose] of ops.entries()){
   if(!isTruth(choose.opcode)||choose.jumpTarget===undefined||targets.has(choose.pc))continue;
   const seed=ops[n-1],first=ops[n+1],body=ops[n+2];
   const initial=scalar(seed),upper=scalar(first);
   if(!seed||!first||!body||initial===undefined||upper===undefined||!(initial<upper)||seed.a===first.a)continue;
   const header=pc.get(choose.jumpTarget);
   if(header===undefined||header<=n+2||header>n+80)continue;
   const [move,ifA,set,ifB,reload,testA,goA,lit,testB,goB]=ops.slice(header,header+10);
   if(!move||!ifA||!set||!ifB||!reload||!testA||!goA||!lit||!testB||!goB)continue;
   const bound=first.a;
   if(move.opcode!==Opcode.MOVE||move.a===bound||move.a===seed.a||set.a===bound||set.a===seed.a||move.a===set.a||
     ifA.opcode!==Opcode.JUMPIFNOT||ifA.a!==move.a||ifA.jumpTarget!==ifB.pc||
     ifB.opcode!==Opcode.JUMPIFNOT||ifB.a!==move.a||ifB.jumpTarget!==lit.pc||
     scalar(set)!==upper||reload.opcode!==Opcode.MOVE||reload.a!==bound||reload.b!==set.a||lit.rawWord!==first.rawWord||lit.aux!==first.aux||
     testA.opcode!==Opcode.JUMPIFNOTLT||testB.opcode!==testA.opcode||testA.a!==seed.a||testB.a!==seed.a||
     testA.aux!==bound||testB.aux!==bound||testA.jumpTarget!==testB.jumpTarget||
     goA.opcode!==Opcode.JUMP||goB.opcode!==Opcode.JUMP||goA.jumpTarget!==body.pc||goB.jumpTarget!==body.pc||
     !ops.some(i=>i.opcode===Opcode.JUMPBACK&&i.jumpTarget===move.pc&&i.pc>=body.pc&&i.pc<move.pc)||
     [seed,choose,first,...ops.slice(header,header+10)].some(i=>pinned(i.pc))||
     targets.has(first.pc)||!dead(body.pc,move.a)||!dead(body.pc,set.a))continue;
   const code=proto.code.slice();
   code[choose.pc]=encodeAd(Opcode.JUMP,0,move.pc-choose.pc-1);
   const instructions=decodeCodeStream(code,proto.constants.length);
   for(const [i,o] of instructions.entries())o.originalPc=ops[i]!.originalPc??o.pc;
   return {...proto,code,instructions};
 }
 return proto;
}
