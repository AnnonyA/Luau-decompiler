import type { DecodedInstruction } from "../decode/DecodedInstruction.js";

export interface RegisterUse {
  count: number;
  firstWrite: number;
}

interface UseEvents {
  reads: number[];
  totals: number[];
  writes: number[];
}

const lowerBound = (values: readonly number[], target: number): number => {
  let lo = 0, hi = values.length;
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (values[mid]! < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

/** Immutable events in one basic block. Read multiplicity is credited before
 * an instruction's writes, even when it reads and writes the same register. */
export function indexRegisterUses(
  instructions: readonly DecodedInstruction[],
  registerCount: number,
  eventLimit: number,
  acceptsUses: (instruction: DecodedInstruction) => boolean,
  openArgumentEnd: (instruction: DecodedInstruction) => number | undefined,
): { eventCount: number; query: (register: number, startPc: number) => RegisterUse } | undefined {
  const slots: Array<UseEvents | undefined> = new Array(registerCount);
  let eventCount = 0;
  const events = (register: number): UseEvents => slots[register] ??= {reads: [], totals: [0], writes: []};
  for (const insn of instructions) {
    const pc = insn.pc;
    const explicit = acceptsUses(insn);
    if (explicit) {
      for (const register of insn.uses) {
        if (++eventCount > eventLimit) return undefined;
        const slot = events(register);
        slot.reads.push(pc);
        slot.totals.push(slot.totals.at(-1)! + 1);
      }
    }
    const openEnd = openArgumentEnd(insn);
    if (openEnd !== undefined) for (let register = insn.a + 1; register < Math.min(openEnd, registerCount); register++) {
      const slot = events(register);
      // The inferred read is one operand if no explicit one was counted.
      if (slot.reads.at(-1) === pc) continue;
      if (++eventCount > eventLimit) return undefined;
      slot.reads.push(pc);
      let multiplicity = 0;
      if (!explicit) for (const operand of insn.uses) if (operand === register) multiplicity++;
      slot.totals.push(slot.totals.at(-1)! + Math.max(1, multiplicity));
    }
    for (const register of insn.defs) {
      if (++eventCount > eventLimit) return undefined;
      events(register).writes.push(pc);
    }
  }
  return {
    eventCount,
    query(register, startPc) {
      const slot = slots[register];
      if (!slot) return {count: 0, firstWrite: Infinity};
      const firstWrite = slot.writes[lowerBound(slot.writes, startPc)] ?? Infinity;
      const lo = lowerBound(slot.reads, startPc), hi = lowerBound(slot.reads, firstWrite + 1);
      return {count: slot.totals[hi]! - slot.totals[lo]!, firstWrite};
    },
  };
}
