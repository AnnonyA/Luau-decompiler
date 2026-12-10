import {decodeCodeStream} from "./DecodedInstruction.js";
import {successors} from "./InstructionEdges.js";
import {CaptureType,encodeAd,isFastCall,Opcode} from "./Opcode.js";
import type {Prototype} from "./Prototype.js";

const ordinaryStores=new Set([Opcode.MOVE,Opcode.LOADN,Opcode.LOADK,Opcode.LOADKX,Opcode.LOADNIL,Opcode.LOADB,
 Opcode.GETIMPORT,Opcode.GETGLOBAL,Opcode.GETTABLE,Opcode.GETTABLEKS,Opcode.GETTABLEN,Opcode.NEWTABLE,
 Opcode.DUPTABLE,Opcode.ADD,Opcode.SUB,Opcode.MUL,Opcode.DIV,Opcode.MINUS,Opcode.LENGTH]);
const plain=new Set([...ordinaryStores,Opcode.JUMP,Opcode.JUMPIF,Opcode.JUMPIFNOT,Opcode.NOP,Opcode.CALL,
 Opcode.CONCAT,Opcode.NAMECALL,Opcode.NAMECALLUDATA,Opcode.NEWCLOSURE,Opcode.CAPTURE,Opcode.CLOSEUPVALS,Opcode.SETTABLE,Opcode.SETTABLEKS,Opcode.SETTABLEN,Opcode.SETLIST,Opcode.RETURN,Opcode.GETVARARGS]);
export function shareMirroredScalarLiteral(proto:Prototype):Prototype {
 const ops=proto.instructions;
 if(proto.locals.length||proto.feedback.length||ops.length>4000)return proto;
 const ids=new Map(ops.map((i,n)=>[i.pc,n]));
 const truth=(o:typeof ops[number])=>o.opcode===Opcode.JUMPIF||o.opcode===Opcode.JUMPIFNOT;
 const at=(pc:number|undefined)=>pc===undefined?undefined:ops[ids.get(pc)??-1];
 const refs=new Set(ops.flatMap(i=>i.capture?.type===CaptureType.REF?[i.capture.source]:[]));
 const ranges=ops.flatMap(i=>i.jumpTarget!==undefined&&(isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT)?[[i.pc,i.jumpTarget]]:[]);
 const pinned=(pc:number)=>ranges.some(([lo,hi])=>lo!<=pc&&pc<=hi!);
 const dead=(start:number,r:number)=>{
  const todo:[number,Map<number,boolean>,number|undefined][]=[[start,new Map(),undefined]];
  const seen=new Set<string>();
  while(todo.length){
   const [pc,known,top]=todo.pop()!;
   const tag=pc+":"+top+":"+JSON.stringify([...known]);
   if(seen.has(tag))continue;
   const i=at(pc);
   if(!i||seen.size>180||!plain.has(i.opcode)||pinned(pc)||i.uses.includes(r)||i.capture?.type===CaptureType.VAL&&i.capture.source===r)return false;
   seen.add(tag);
   const open=i.call?.argumentCount==="multret"?i.call.argumentBase:
    i.opcode===Opcode.SETLIST&&i.c===0?i.b:i.opcode===Opcode.RETURN&&i.b===0?i.a:undefined;
   if(open!==undefined&&r>=open&&(top===undefined||top<open||top>r))return false;
   if(i.opcode===Opcode.RETURN||ordinaryStores.has(i.opcode)&&i.a===r&&i.defs.length===1)continue;
   const state=new Map(known);
   for(const v of i.defs)state.delete(v);
   let nextTop=top;
   if(i.call){nextTop=i.call.resultCount==="multret"?i.a:undefined;}
   if(i.opcode===Opcode.GETVARARGS&&i.b===0)nextTop=i.a;
   if(i.call?.resultCount==="multret"||i.opcode===Opcode.GETVARARGS&&i.b===0)
    for(const v of state.keys())if(v>=i.a)state.delete(v);
   if(!i.call&&i.opcode!==Opcode.GETVARARGS&&i.opcode!==Opcode.NOP&&i.opcode!==Opcode.JUMP&&
      i.opcode!==Opcode.JUMPIF&&i.opcode!==Opcode.JUMPIFNOT)nextTop=undefined;
   const fall=at(i.pc+i.width)?.pc;
   if(truth(i)&&!refs.has(i.a)){
    const old=state.get(i.a);
    for(const yes of old===undefined?[true,false]:[old]){
     const next=yes===(i.opcode===Opcode.JUMPIF)?i.jumpTarget:fall;
     if(next===undefined)return false;
     todo.push([next,new Map(state).set(i.a,yes),nextTop]);
    }
   }else for(const next of successors(i,fall))todo.push([next,state,nextTop]);
  }
  return true;
 };
 for(let n=0;n+8<ops.length;n++){
  const [choose,save,again,move,left,value,right,tail,reenter]=ops.slice(n,n+9);
  if(!choose||!save||!again||!move||!left||!value||!right||!tail||!reenter)continue;
  if(!truth(choose)||again.opcode!==choose.opcode||tail.opcode!==choose.opcode||
     choose.a!==again.a||choose.a!==tail.a||choose.jumpTarget!==tail.pc||
     again.jumpTarget!==value.pc||tail.jumpTarget!==value.pc||
     save.opcode!==Opcode.LOADK||value.opcode!==Opcode.LOADK||save.constantIndex!==value.constantIndex||
     move.opcode!==Opcode.MOVE||move.a!==value.a||move.b!==save.a||save.a===choose.a||value.a===choose.a||
     left.opcode!==Opcode.JUMP||right.opcode!==Opcode.JUMP||reenter.opcode!==Opcode.JUMP||
     left.jumpTarget!==right.jumpTarget||left.jumpTarget===undefined||left.jumpTarget<=reenter.pc||
     reenter.jumpTarget!==move.pc||[save.a,choose.a,value.a].some(r=>refs.has(r)))continue;
  const kind=proto.constants[save.constantIndex??-1]?.kind;
  if(kind!=="string"&&kind!=="number"&&kind!=="boolean"&&kind!=="nil")continue;
  if(ops.slice(n,n+9).some(i=>pinned(i.pc))||!dead(left.jumpTarget,save.a))continue;
  const code=proto.code.slice();
  code[choose.pc]=encodeAd(Opcode.JUMP,0,value.pc-choose.pc-1);
  const instructions=decodeCodeStream(code,proto.constants.length);
  for(const [index,i] of instructions.entries())i.originalPc=ops[index]!.originalPc??i.pc;
  return {...proto,code,instructions};
 }
 for(let n=0;n+7<ops.length;n++){
  const [choose,load,again,move]=ops.slice(n,n+4);
  if(!choose||!load||!again||!move||!truth(choose)||choose.jumpTarget!==again.pc||
     again.opcode!==choose.opcode||again.a!==choose.a||load.opcode!==Opcode.GETTABLEKS||
     move.opcode!==Opcode.MOVE||move.b!==load.a||load.a===move.a||load.a===choose.a||
     move.a===choose.a||[load.a,load.b,move.a,choose.a].some(r=>refs.has(r)))continue;
  const right=at(again.jumpTarget), k=right?ids.get(right.pc):undefined;
  if(k===undefined||k<=n+4||k>n+13||right?.opcode!==Opcode.GETTABLEKS||
     right.a!==move.a||right.b!==load.b||right.aux!==load.aux)continue;
  const bridge=ops[k-1], middle=ops.slice(n+4,k-1), aligned=ops.slice(k+1,k+1+middle.length);
  if(bridge?.opcode!==Opcode.JUMP||middle.length<1||aligned.length!==middle.length||middle.some((i,j)=>
      ![Opcode.MOVE,Opcode.LOADN,Opcode.LOADK,Opcode.LOADKX,Opcode.LOADNIL].includes(i.opcode)||
      i.uses.includes(load.a)||i.defs.includes(load.a)||i.rawWord!==aligned[j]?.rawWord||i.aux!==aligned[j]?.aux))continue;
  const sink=ops[k+1+middle.length];
  if(!sink||sink.pc!==bridge.jumpTarget||sink.opcode!==Opcode.CALL||
     sink.call?.argumentCount==="multret"||ops.slice(n,k+2+middle.length).some(i=>pinned(i.pc))||
     !dead(sink.pc,load.a))continue;
  const code=proto.code.slice();code[choose.pc]=encodeAd(Opcode.JUMP,0,right.pc-choose.pc-1);
  const instructions=decodeCodeStream(code,proto.constants.length);
  for(const [index,i] of instructions.entries())i.originalPc=ops[index]!.originalPc??i.pc;
  return {...proto,code,instructions};
 }
 return proto;
}
