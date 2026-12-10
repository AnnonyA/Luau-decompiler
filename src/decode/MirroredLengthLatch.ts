import { decodeCodeStream, type DecodedInstruction } from "./DecodedInstruction.js";
import { encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

/** Share exact length/compare latches without eliminating the native poll
 * of a different predecessor. The observation of length happens once. */
export function shareMirroredLengthLatch(proto: Prototype): Prototype {
  const ops=proto.instructions;
  if(proto.locals.length||proto.feedback.length||ops.length>1500||!ops.some(i=>i.opcode===Opcode.LENGTH))return proto;
  const byPc=new Map(ops.map((i,n)=>[i.pc,n]));
  const at=(pc:number|undefined)=>pc===undefined?undefined:ops[byPc.get(pc)??-1];
  const next=(i:DecodedInstruction)=>at(i.pc+i.width);
  const pinned=ops.flatMap(i=>i.jumpTarget!==undefined&&(isFastCall(i.opcode)||
    i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT) ? [[i.pc,i.jumpTarget] as const] : []);
  const protectedPc=(pc:number)=>pinned.some(([a,b])=>a<=pc&&pc<=b);
  const copies=ops.filter(i=>i.opcode===Opcode.LENGTH);
  const trim=(pc:number|undefined)=>{
    for(let fuel=0;fuel<4&&pc!==undefined;fuel++){
      const op=at(pc);
      if(!op||protectedPc(pc))return;
      if(op.opcode!==Opcode.JUMP)return pc;
      pc=op.jumpTarget;
    }
  };
  const compare=(a:DecodedInstruction|undefined,b:DecodedInstruction|undefined)=>{
    if (!a||!b||a.opcode!==Opcode.JUMPIFNOTLE||a.opcode!==b.opcode||a.a!==b.a||a.aux!==b.aux||
        protectedPc(a.pc)||protectedPc(b.pc))return false;
    const yes=trim(a.jumpTarget), no=trim(next(a)?.pc);
    return yes!==undefined&&no!==undefined&&yes!==no&&yes===trim(b.jumpTarget)&&no===trim(next(b)?.pc);
  };
  for(const poll of ops){
    if(poll.opcode!==Opcode.JUMPBACK||poll.jumpTarget===undefined||protectedPc(poll.pc))continue;
    const length=at(poll.jumpTarget), test=length&&next(length);
    if(length?.opcode!==Opcode.LENGTH||!test||test.aux!==length.a||protectedPc(length.pc))continue;
    for(const copy of copies){
      if(copy===length||copy.rawWord!==length.rawWord||copy.aux!==length.aux||protectedPc(copy.pc))continue;
      const go=next(copy);
      if(go?.opcode!==Opcode.JUMP||protectedPc(go.pc)||!compare(at(go.jumpTarget),test))continue;
      const offset=length.pc-copy.pc-1;
      if(offset < -32768 || offset > 32767)continue;
      const code=proto.code.slice();
      code[copy.pc]=encodeAd(Opcode.JUMP,0,offset);
      const instructions=decodeCodeStream(code,proto.constants.length);
      for(const [n,op] of instructions.entries())op.originalPc=ops[n]!.originalPc??op.pc;
      return {...proto,code,instructions};
    }
  }
  return proto;
}
