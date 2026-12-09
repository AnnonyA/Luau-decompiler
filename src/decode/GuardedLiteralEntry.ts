import { decodeCodeStream, type DecodedInstruction } from "./DecodedInstruction.js";
import { encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

/** A splitter may guard a scratch literal and immediately guard its MOVE
 * with the same polarity. Reshare the exact direct load and duplicated
 * next decision without assuming that the scratch exists on other paths. */
export function shareGuardedLiteralEntry(proto: Prototype): Prototype {
  const ops = proto.instructions;
  if (proto.locals.length || proto.feedback.length || ops.length > 1500) return proto;
  const byPc = new Map(ops.map((i, n) => [i.pc, n]));
  const at = (pc: number | undefined) => pc === undefined ? undefined : ops[byPc.get(pc) ?? -1];
  const next = (i: DecodedInstruction) => at(i.pc + i.width);
  const truth = (i: DecodedInstruction | undefined) => i?.opcode === Opcode.JUMPIF || i?.opcode === Opcode.JUMPIFNOT;
  const pinned = ops.flatMap(i => i.jumpTarget !== undefined &&
    (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)
    ? [[i.pc, i.jumpTarget] as const] : []);
  const covered = (pc: number) => pinned.some(([a, b]) => a <= pc && pc <= b);
  const plain = (start: DecodedInstruction | undefined) => {
    let i = start;
    for (let n = 0; i && n < 4 && !covered(i.pc); n++) {
      if (i.opcode !== Opcode.JUMP) return i.pc;
      i = at(i.jumpTarget);
    }
  };
  for (let n = 2; n + 2 < ops.length; n++) {
    const gate = ops[n - 2]!, scratch = ops[n - 1]!, select = ops[n]!;
    const move = ops[n + 1]!, branch = ops[n + 2]!, literal = at(select.jumpTarget);
    if (!truth(gate) || gate.opcode !== select.opcode || gate.a !== select.a || gate.jumpTarget !== select.pc ||
        scratch.opcode !== Opcode.LOADK || scratch.a === gate.a || move.opcode !== Opcode.MOVE || move.b !== scratch.a ||
        literal?.opcode !== Opcode.LOADK || literal.a !== move.a || literal.constantIndex !== scratch.constantIndex ||
        !truth(branch) || [gate, scratch, select, move, branch, literal].some(i => covered(i.pc)) ||
        ops.some(i => i !== gate && i.jumpTarget === select.pc)) continue;
    const constant = proto.constants[scratch.constantIndex ?? -1];
    if (!constant || !["nil","boolean","number","string"].includes(constant.kind)) continue;
    const compare = next(literal);
    if (compare?.opcode !== branch.opcode || compare.a !== branch.a || covered(compare.pc)) continue;
    const yes = plain(at(branch.jumpTarget)), no = plain(next(branch));
    if (yes === undefined || no === undefined || yes === no ||
      yes !== plain(at(compare.jumpTarget)) || no !== plain(next(compare))) continue;
    const offset = literal.pc - select.pc - 1;
    if (offset < 0 || offset > 32767) continue;
    const code = proto.code.slice();
    code[select.pc] = encodeAd(Opcode.JUMP, 0, offset);
    const instructions = decodeCodeStream(code, proto.constants.length);
    for (const [i, op] of instructions.entries()) op.originalPc = ops[i]!.originalPc ?? op.pc;
    return { ...proto, code, instructions };
  }
  return proto;
}
