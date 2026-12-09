import {decodeCodeStream} from "./DecodedInstruction.js";
import {encodeAd,isFastCall,Opcode} from "./Opcode.js";
import type {Prototype} from "./Prototype.js";

/** Point a copied, terminal GETVARARGS at the original adjacent producer.
 * Both routes initialize exactly the same native pack and keep their setup.
 * Only a plain jump may have separated the copy from the shared consumer. */
export function shareOpenVarargInputs(proto:Prototype):Prototype {
 const ops=proto.instructions;
 if(!proto.isVararg||proto.locals.length||proto.feedback.length||ops.length>5000)return proto;
 const callAt=new Map(ops.map((o,n)=>[o.pc,n]));
 const protectedWindows=ops.flatMap(i=>i.jumpTarget!==undefined&&
  (isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT)
  ? [[i.pc,i.jumpTarget] as const] : []);
 const covered=(pc:number)=>protectedWindows.some(([lo,hi])=>lo<=pc&&pc<=hi);
 let code:Uint32Array|undefined;
 for(let n=0;n+1<ops.length;n++){
  const copy=ops[n]!, through=ops[n+1]!;
  if(copy.opcode!==Opcode.GETVARARGS||copy.b!==0||through.opcode!==Opcode.JUMP||
     through.jumpTarget===undefined||through.jumpTarget<=through.pc||through.jumpTarget-copy.pc>64)continue;
  const k=callAt.get(through.jumpTarget), consumer=k===undefined?undefined:ops[k];
  const native=k===undefined?undefined:ops[k-1];
  if(native?.opcode!==Opcode.GETVARARGS||native.b!==0||native.a!==copy.a||native.pc<=through.pc||
     native.pc+native.width!==consumer?.pc||consumer.opcode!==Opcode.CALL||
     consumer.call?.argumentCount!=="multret"||copy.a<consumer.call.argumentBase||
     [copy.pc,through.pc,native.pc,consumer.pc].some(covered))continue;
  // Preserve alternate ingress to either call setup. The replacement
  // only redirects the old intrinsic, not any setter preceding it.
  const offset=native.pc-copy.pc-1;
  if(offset<=0||offset>32767)continue;
  code??=proto.code.slice();
  code[copy.pc]=encodeAd(Opcode.JUMP,0,offset);
 }
 // Two identical open call packets can have only an ordinary
 // bridge to the same top consumer. Keep each argument setup; merge
 // the vararg producer, the identical call, and its immediate transfer.
 if(!code)for(let n=0;n+2<ops.length;n++){
  const left=ops[n]!, call=ops[n+1]!,bridge=ops[n+2]!;
  if(left.opcode!==Opcode.GETVARARGS||left.b!==0||
     call.opcode!==Opcode.CALL||call.b!==0||call.c!==0||left.a<call.a+1||
     bridge.opcode!==Opcode.JUMP||bridge.jumpTarget===undefined||
     bridge.jumpTarget<=bridge.pc||bridge.jumpTarget-left.pc>50)continue;
  const consumer=ops[callAt.get(bridge.jumpTarget)??-1];
  if(consumer?.opcode!==Opcode.CALL||consumer.b!==0||call.a<=consumer.a)continue;
  const k=callAt.get(consumer.pc)!;
  const other=ops.slice(n+3,k).findIndex((right,index)=>{
    if(right.rawWord!==left.rawWord||covered(right.pc))return false;
    const rightCall=ops[n+4+index], tail=ops[n+5+index];
    return rightCall?.rawWord===call.rawWord&&!covered(rightCall.pc)&&
      (tail===consumer||tail?.opcode===Opcode.JUMP&&tail.jumpTarget===consumer.pc&&!covered(tail.pc));
  });
  if(other<0||[left,call,bridge,consumer].some(i=>covered(i.pc)))continue;
  const right=ops[n+3+other]!;
  code??=proto.code.slice();
  code[left.pc]=encodeAd(Opcode.JUMP,0,right.pc-left.pc-1);
 }
 if(!code)return proto;
 const instructions=decodeCodeStream(code,proto.constants.length);
 for(const [n,i] of instructions.entries())i.originalPc=ops[n]!.originalPc??i.pc;
 return {...proto,code,instructions};
}
