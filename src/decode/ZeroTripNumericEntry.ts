import { buildControlFlowGraph } from "../cfg/ControlFlowGraph.js";
import { decodeCodeStream } from "./DecodedInstruction.js";
import { encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

/** The native prep only converts nonnumbers. With all three literal numbers
 * and a provably false initial test, its original skip edge is unconditional. */
export function retainProvenNumericSkip(proto:Prototype):Prototype {
  const ops=proto.instructions;
  if(proto.locals.length||proto.feedback.length||!ops.some(i=>i.opcode===Opcode.FORNPREP))return proto;
  const pinned=ops.flatMap(i=>i.jumpTarget!==undefined&&(isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT)
    ? [[i.pc,i.jumpTarget] as const] : []);
  const covered=(pc:number)=>pinned.some(([x,y])=>x<=pc&&pc<=y);
  const cfg=buildControlFlowGraph(proto);
  const steps=cfg.blocks.filter(b=>!b.unreachable&&b.instructions.at(-1)?.opcode===Opcode.FORNLOOP);
  let code:Uint32Array|undefined;
  for(const b of cfg.blocks){
    const prep=b.instructions.at(-1);
    if(b.unreachable||prep?.opcode!==Opcode.FORNPREP||prep.jumpTarget===undefined||prep.jumpTarget<=prep.pc||
       b.fallthrough===undefined||b.branch===undefined||covered(prep.pc))continue;
    const values=new Map<number,number>();
    for(const load of b.instructions.slice(-4,-1)){
      // A landing instruction at the beginning of this block still
      // executes on every incoming edge. Leave that instruction untouched.
      const insidePinnedSkip = pinned.some(([lo, hi]) => lo < load.pc && load.pc < hi);
      if (covered(load.pc) && (load.pc !== b.startPc || insidePinnedSkip)) break;
      const k=load.constantIndex===undefined?undefined:proto.constants[load.constantIndex];
      const n=load.opcode===Opcode.LOADN?load.d:
        (load.opcode===Opcode.LOADK||load.opcode===Opcode.LOADKX)&&k?.kind==="number"?k.value:undefined;
      if(n===undefined||!Number.isFinite(n))break;
      values.set(load.a,n);
    }
    const limit=values.get(prep.a),step=values.get(prep.a+1),index=values.get(prep.a+2);
    if(limit===undefined||step===undefined||index===undefined||(step>0?index<=limit:limit<=index))continue;
    // Ordinary loops already reconstruct correctly. This pass only removes a
    // first-entry edge when a remaining iteration has a different header.
    const body=b.fallthrough;
    const associated=steps.filter(s=>s.instructions.at(-1)?.a===prep.a);
    if(!associated.length||associated.some(s=>s.branch===body))continue;
    code??=proto.code.slice();
    code[prep.pc]=encodeAd(Opcode.JUMP,0,prep.jumpTarget-prep.pc-1);
  }
  if(!code)return proto;
  const instructions=decodeCodeStream(code,proto.constants.length);
  for(const [n,i] of instructions.entries())i.originalPc=ops[n]!.originalPc??i.pc;
  return {...proto,code,instructions};
}
