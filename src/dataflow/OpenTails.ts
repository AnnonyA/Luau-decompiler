import type { DecodedInstruction } from "../decode/DecodedInstruction.js";
import { successors } from "../decode/InstructionEdges.js";
import { isFastCall, Opcode } from "../decode/Opcode.js";

/** A top-bounded result tail cannot read older scalars above its base.
 * This is a register-liveness fact, not a producer identity: two complete
 * packs from different paths may have the same proved base. A write into
 * the tail, or any path without that base, still makes the fact unknown. */
export function openTailsAt(insns: readonly DecodedInstruction[]): Map<number, number> {
  if (!insns.length) return new Map();
  type Tail = { base: number };
  const byPc = new Map(insns.map((insn, index) => [insn.pc, index]));
  const incoming = new Map<number, Tail | undefined>([[insns[0]!.pc, undefined]]);
  const transparent = new Set([Opcode.NOP, Opcode.COVERAGE, Opcode.MOVE, Opcode.LOADNIL, Opcode.LOADB,
    Opcode.LOADN, Opcode.LOADK, Opcode.LOADKX, Opcode.GETUPVAL, Opcode.GETIMPORT, Opcode.GETGLOBAL,
    Opcode.JUMP, Opcode.JUMPX, Opcode.JUMPIF, Opcode.JUMPIFNOT]);
  const work = [insns[0]!.pc], queued = new Set(work);
  let cursor = 0, budget = Math.max(10000, insns.length * 256);
  while (cursor < work.length && --budget >= 0) {
    const pc = work[cursor++]!; queued.delete(pc);
    const index = byPc.get(pc)!, insn = insns[index]!;
    let tail = incoming.get(pc);
    if (insn.call?.resultCount === "multret" || (insn.opcode === Opcode.GETVARARGS && insn.b === 0)) {
      tail = { base: insn.a };
    } else if (!tail || (!transparent.has(insn.opcode) && !isFastCall(insn.opcode)) ||
        insn.defs.some(register => register >= tail!.base)) tail = undefined;
    for (const target of successors(insn, insns[index + 1]?.pc)) {
      if (!byPc.has(target)) continue;
      const known = incoming.has(target), previous = incoming.get(target);
      const merged = !known ? tail : previous && tail && previous.base === tail.base ? previous : undefined;
      if (!known || merged !== previous) {
        incoming.set(target, merged);
        if (!queued.has(target)) { work.push(target); queued.add(target); }
      }
    }
  }
  return budget < 0 ? new Map() : new Map([...incoming].flatMap(([pc, tail]) => tail ? [[pc, tail.base]] : []));
}
