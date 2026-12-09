import { buildControlFlowGraph } from "../cfg/ControlFlowGraph.js";
import { decodeCodeStream } from "./DecodedInstruction.js";
import { encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

/** Join a known-nil first trip to the existing polled header. The extra
 * selector in the polled copy takes the same edge on that first trip only. */
export function shareKnownNilPollingEntry(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length ||
      !proto.instructions.some(i=>i.opcode===Opcode.JUMPBACK)) return proto;
  const cfg=buildControlFlowGraph(proto);
  const pinned=new Set<number>();
  for (const i of proto.instructions) if (i.jumpTarget!==undefined&&
      (isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT))
    for (let pc=i.pc;pc<=i.jumpTarget;pc++) pinned.add(pc);
  for (const entry of cfg.blocks) {
    const sel=entry.instructions.at(-1);
    if (entry.unreachable||(sel?.opcode!==Opcode.JUMPIF&&sel?.opcode!==Opcode.JUMPIFNOT)||
        entry.branch===undefined||entry.fallthrough===undefined||pinned.has(sel.pc)) continue;
    for (const [coldId,hotId] of [[entry.branch,entry.fallthrough],[entry.fallthrough,entry.branch]] as const) {
      const cold=cfg.blocks[coldId]!, hot=cfg.blocks[hotId]!;
      const c=cold.instructions[0], h=hot.instructions[0];
      if (cold===hot||cold.unreachable||hot.unreachable||cold.predecessors.length!==1||
          cold.predecessors[0]!==entry.id||cold.instructions.length!==1||hot.instructions.length!==1||
          c?.opcode!==Opcode.JUMPIFNOT||h?.opcode!==c.opcode||c.a!==h.a||
          cold.branch===undefined||cold.branch!==hot.branch||cold.fallthrough===undefined||
          hot.fallthrough===undefined||pinned.has(c.pc)||pinned.has(h.pc)) continue;
      if (!hot.predecessors.some(i=>i!==entry.id&&cfg.blocks[i]!.branch===hot.id&&
          !cfg.blocks[i]!.unreachable&&cfg.blocks[i]!.instructions.at(-1)?.opcode===Opcode.JUMPBACK)) continue;
      const a=cfg.blocks[cold.fallthrough]!, b=cfg.blocks[hot.fallthrough]!;
      const [move]=a.instructions, [copy,test]=b.instructions;
      if (a.predecessors.length!==1||a.predecessors[0]!==cold.id||b.predecessors.length!==1||
          b.predecessors[0]!==hot.id||a.instructions.length!==1||b.instructions.length!==2||
          move?.opcode!==Opcode.MOVE||copy?.rawWord!==move.rawWord||test?.opcode!==Opcode.JUMPIFNOT||
          test.a!==copy.a||a.fallthrough===undefined||a.fallthrough!==b.branch||
          a.fallthrough===cold.id||a.fallthrough===hot.id||
          [move,copy,test].some(i=>pinned.has(i.pc))) continue;
      // Walk backward only over non-observing, local register writes. A
      // call, closure, or unknown writer ends the first-entry fact.
      let known=false;
      for (let n=entry.instructions.length-2;n>=0;n--) {
        const i=entry.instructions[n]!;
        if (i.opcode===Opcode.NOP) continue;
        if (i.opcode!==Opcode.LOADNIL&&i.opcode!==Opcode.LOADN&&
            i.opcode!==Opcode.LOADK&&i.opcode!==Opcode.MOVE) break;
        if (i.a===move.b) { known=i.opcode===Opcode.LOADNIL; break; }
      }
      const offset=h.pc-c.pc-1;
      if (!known||offset < -32768||offset>32767) continue;
      const code=proto.code.slice();
      code[c.pc]=encodeAd(Opcode.JUMP,0,offset);
      const instructions=decodeCodeStream(code,proto.constants.length);
      for (let n=0;n<instructions.length;n++)
        instructions[n]!.originalPc=proto.instructions[n]!.originalPc??instructions[n]!.pc;
      return {...proto,code,instructions};
    }
  }
  return proto;
}
