import {buildControlFlowGraph} from "../cfg/ControlFlowGraph.js";
import {decodeCodeStream} from "./DecodedInstruction.js";
import {CaptureType,encodeAd,isFastCall,Opcode} from "./Opcode.js";
import type {Prototype} from "./Prototype.js";

/** One arm can read a scratch initialized only on the matching truthiness
 * edge of an earlier fork. Prefer the ordinary direct source when every
 * feasible predecessor proves that same register copy. */
export function collapseCorrelatedMoveArms(p:Prototype):Prototype {
  const ops=p.instructions;
  if(p.locals.length||p.feedback.length||ops.length>6000||!ops.some(i=>i.opcode===Opcode.MOVE))return p;
  const cfg=buildControlFlowGraph(p);
  const windows=ops.flatMap(i=>i.jumpTarget!==undefined&&
    (isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT)
    ? [[i.pc,i.jumpTarget] as const]:[]);
  const protectedPc=(pc:number)=>windows.some(([a,b])=>a<=pc&&pc<=b);
  const refs=new Set(ops.flatMap(i=>i.capture?.type===CaptureType.REF?[i.capture.source]:[]));
  const seek=(id:number)=>{
    const b=cfg.blocks[id];
    if(!b||b.unreachable||b.successors.length!==1||b.instructions.length>5||
       b.instructions.some(i=>protectedPc(i.pc)))return;
    const move=b.instructions.find(i=>i.opcode===Opcode.MOVE);
    if(!move||b.instructions.some(i=>i!==move&&i.opcode!==Opcode.JUMP&&i.opcode!==Opcode.NOP))return;
    return {b,move,next:b.successors[0]!};
  };
  let code:Uint32Array|undefined;
  for(const branch of cfg.blocks){
    if(branch.id===0||branch.unreachable||branch.predecessors.length<2||branch.predecessors.length>6||
       branch.branch===undefined||branch.fallthrough===undefined)continue;
    const guard=branch.instructions.at(-1)!;
    if((guard.opcode!==Opcode.JUMPIF&&guard.opcode!==Opcode.JUMPIFNOT)||protectedPc(guard.pc)||
       branch.instructions.slice(0,-1).some(i=>i.opcode!==Opcode.NOP))continue;
    const picked=seek(branch.branch), other=seek(branch.fallthrough);
    if(!picked||!other||picked.next!==other.next||picked.move.a!==other.move.a||
       picked.move.b===other.move.b||picked.b.id===other.b.id)continue;
    // Try either orientation. The candidate must actually have at least
    // one infeasible incoming edge as well as an observed scratch copy.
    for(const [armed,direct,armedTruthy] of [[picked,other,guard.opcode===Opcode.JUMPIF],
          [other,picked,guard.opcode===Opcode.JUMPIFNOT]] as const){
      const scratch=armed.move.b, source=direct.move.b;
      if(scratch===guard.a||source===guard.a||armed.move.a===guard.a||
         [scratch,source,guard.a].some(r=>refs.has(r)))continue;
      let denied=0,copied=0;
      const prove=branch.predecessors.every(id=>{
        const b=cfg.blocks[id]!;
        if(b.unreachable)return true;
        const last=b.instructions.at(-1);
        if(!last||protectedPc(last.pc)||code&&code[last.pc]!==last.rawWord)return false;
        if((last.opcode===Opcode.JUMPIF||last.opcode===Opcode.JUMPIFNOT)&&last.a===guard.a){
          const taken=b.branch===branch.id,fall=b.fallthrough===branch.id;
          if(taken!==fall&&(taken===(last.opcode===Opcode.JUMPIF))!==armedTruthy){
            denied++;return true;
          }
          return false;
        }
        if(b.successors.length!==1||b.successors[0]!==branch.id||b.instructions.length>8)return false;
        let j=b.instructions.length-1;
        while(b.instructions[j]?.opcode===Opcode.JUMP||b.instructions[j]?.opcode===Opcode.NOP)j--;
        const assignment=b.instructions[j];
        if(assignment?.opcode!==Opcode.MOVE||assignment.a!==scratch||assignment.b!==source||
           protectedPc(assignment.pc)||code&&code[assignment.pc]!==assignment.rawWord)return false;
        copied++;return true;
      });
      if(!prove||!denied||!copied)continue;
      const offset=direct.b.startPc-guard.pc-1;
      if(offset< -32768||offset>32767)continue;
      code??=p.code.slice();
      code[guard.pc]=encodeAd(Opcode.JUMP,0,offset);break;
    }
  }
  if(!code)return p;
  const original=new Map(ops.map(i=>[i.pc,i.originalPc??i.pc]));
  const instructions=decodeCodeStream(code,p.constants.length);
  for(const i of instructions)i.originalPc=original.get(i.pc);
  return {...p,code,instructions};
}
