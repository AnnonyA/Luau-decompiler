import type { DecodedInstruction } from "./DecodedInstruction.js";
import { isFastCall, Opcode } from "./Opcode.js";

export function unconditional(insn: DecodedInstruction): boolean {
  return insn.opcode === Opcode.JUMP || insn.opcode === Opcode.JUMPX || insn.opcode === Opcode.JUMPBACK ||
    insn.opcode === Opcode.FORGPREP || insn.opcode === Opcode.FORGPREP_INEXT || insn.opcode === Opcode.FORGPREP_NEXT ||
    (insn.opcode === Opcode.LOADB && insn.c !== 0);
}

export function successors(insn: DecodedInstruction, next: number | undefined, decision?: boolean): number[] {
  if (insn.opcode === Opcode.RETURN) return [];
  if (insn.jumpTarget !== undefined && !isFastCall(insn.opcode)) {
    if (unconditional(insn) || decision === true) return [insn.jumpTarget];
    if (decision === false) return next === undefined ? [] : [next];
    return next === undefined ? [insn.jumpTarget] : [next, insn.jumpTarget];
  }
  return next === undefined ? [] : [next];
}
