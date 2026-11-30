import type { DecodedInstruction } from "../decode/DecodedInstruction.js";
import { Opcode } from "../decode/Opcode.js";
import type { Prototype } from "../decode/Prototype.js";

const registerArithmetic = new Set([Opcode.ADD, Opcode.SUB, Opcode.MUL, Opcode.DIV, Opcode.MOD]);
const constantArithmetic = new Set([Opcode.ADDK, Opcode.SUBK, Opcode.MULK, Opcode.DIVK, Opcode.MODK]);
const minLength = 512;
const maxPeriod = 128;

export function repeatedArithmeticRegion(
  code: DecodedInstruction[], start: number, proto: Prototype, consumed: ReadonlySet<number>,
): { cycle: DecodedInstruction[]; input: number; written: Set<number>; repeats: number } | undefined {
  if (code.length - start < minLength) return;
  const written = new Set<number>();
  const inputs = new Set<number>();
  for (let period = 1; period <= maxPeriod; period++) {
    const insn = code[start + period - 1]!;
    if (consumed.has(insn.pc)) return;
    if (insn.opcode === Opcode.LOADK || constantArithmetic.has(insn.opcode)) {
      if (proto.constants[insn.constantIndex!]?.kind !== "number") return;
    } else if (insn.opcode !== Opcode.LOADN && !registerArithmetic.has(insn.opcode)) return;

    for (const slot of insn.uses) if (!written.has(slot)) inputs.add(slot);
    written.add(insn.a);
    if (inputs.size > 1 || written.size > 8) return;
    const input = inputs.values().next().value;
    if (input === undefined || !written.has(input) || code[start + period]!.rawWord !== code[start]!.rawWord) continue;

    let length = period;
    while (start + length < code.length) {
      const next = code[start + length]!;
      if (next.rawWord !== code[start + length % period]!.rawWord || consumed.has(next.pc)) break;
      length++;
    }
    const repeats = Math.floor(length / period);
    if (repeats >= 4 && repeats * period >= minLength) {
      return { cycle: code.slice(start, start + period), input, written, repeats };
    }
  }
}
