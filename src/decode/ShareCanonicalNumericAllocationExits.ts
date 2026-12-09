import { buildControlFlowGraph, type BasicBlock } from "../cfg/ControlFlowGraph.js";
import { computeDominators } from "../cfg/Dominators.js";
import { decodeCodeStream } from "./DecodedInstruction.js";
import { CaptureType, encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

/** A canonical loop can still have duplicated exit setup. Keep its actual
 * prep test and iteration effects; redirect the skipped edge only when both
 * exits construct the exact same empty shape and assign the same scalar
 * seeds on their way to the same successor. */
export function shareCanonicalNumericAllocationExits(p:Prototype):Prototype {
  const ops=p.instructions;
  if(p.locals.length||p.feedback.length||ops.length>8192||
     !ops.some(i=>i.opcode===Opcode.FORNPREP)||
     ops.some(i=>i.capture?.type===CaptureType.REF))return p;
  const cfg=buildControlFlowGraph(p), blocks=cfg.blocks;
  const steps=blocks.filter(b=>!b.unreachable&&b.instructions.at(-1)?.opcode===Opcode.FORNLOOP);
  if(!steps.length)return p;
  const dom=computeDominators(cfg);
  const packet=(b:BasicBlock)=>{
    if(b.unreachable||b.successors.length!==1)return;
    const instructions=b.instructions.filter(i=>i.opcode!==Opcode.NOP);
    const tail=instructions.at(-1);
    if(tail?.opcode===Opcode.JUMP||tail?.opcode===Opcode.JUMPX)instructions.pop();
    if(instructions.length!==2||instructions[0]?.opcode!==Opcode.NEWTABLE||
       ![Opcode.LOADN,Opcode.LOADK,Opcode.LOADKX].includes(instructions[1]!.opcode)||
       instructions[0].a===instructions[1]!.a)return;
    return {join:b.successors[0],instructions};
  };
  const changes=new Map<number,number>();
  for(const b of blocks){
    const prep=b.instructions.at(-1);
    if(b.unreachable||prep?.opcode!==Opcode.FORNPREP||b.branch===undefined||b.fallthrough===undefined)continue;
    const candidates=steps.filter(step=>step.branch===b.fallthrough&&step.instructions.at(-1)!.a===prep.a&&
      dom.dominates(b.id,step.id));
    if(candidates.length!==1)continue;
    const tail=candidates[0]!.fallthrough;
    if(tail===undefined||tail===b.branch||tail===b.fallthrough)continue;
    const zero=blocks[b.branch]!, exhausted=blocks[tail]!;
    const x=packet(zero),y=packet(exhausted);
    if(!x||!y||x.join!==y.join||x.join===zero.id||x.join===exhausted.id||
       x.instructions.some((i,n)=>i.rawWord!==y.instructions[n]!.rawWord||i.aux!==y.instructions[n]!.aux))continue;
    const offset=exhausted.startPc-prep.pc-1;
    if(offset< -32768||offset>32767||ops.some(i=>i.jumpTarget!==undefined&&i.pc<=prep.pc&&i.jumpTarget>=prep.pc&&
       (isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT)))continue;
    changes.set(prep.pc,encodeAd(Opcode.FORNPREP,prep.a,offset));
  }
  if(!changes.size)return p;
  const code=p.code.slice();
  for(const [pc,word] of changes)code[pc]=word;
  const origin=new Map(ops.map(i=>[i.pc,i.originalPc??i.pc]));
  const instructions=decodeCodeStream(code,p.constants.length).map(i=>({...i,originalPc:origin.get(i.pc)}));
  return {...p,code,instructions};
}
