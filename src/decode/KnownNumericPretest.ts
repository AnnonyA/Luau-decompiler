import { decodeCodeStream } from "./DecodedInstruction.js";
import { encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

/** A split while entry may either take its first numeric comparison or
 * bypass that comparison to its ordinary body. Prefer the actual header
 * when a private pure prefix proves the comparison falls through. */
export function shareKnownNumericPretest(proto: Prototype): Prototype {
  const ops = proto.instructions;
  if (proto.feedback.length || proto.locals.length || !ops.some(i => i.opcode === Opcode.JUMPBACK)) return proto;
  const incoming = new Set(ops.flatMap(i => i.jumpTarget === undefined ? [] : [i.jumpTarget]));
  const pollingHeads = new Set(ops.filter(i => i.opcode === Opcode.JUMPBACK && i.jumpTarget !== undefined &&
    i.jumpTarget < i.pc).map(i => i.jumpTarget!));
  const pinned = ops.flatMap(i => i.jumpTarget !== undefined &&
    (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)
    ? [[i.pc, i.jumpTarget] as const] : []);
  const covered = (pc: number) => pinned.some(([lo, hi]) => lo <= pc && pc <= hi);
  const scratch = new Set([Opcode.LOADK, Opcode.LOADKX, Opcode.LOADN, Opcode.MOVE, Opcode.NOP]);
  for (let n = 1; n + 2 < ops.length; n++) {
    const select = ops[n]!, header = ops[n + 1]!, body = ops[n + 2]!;
    if ((select.opcode !== Opcode.JUMPIF && select.opcode !== Opcode.JUMPIFNOT) ||
        (header.opcode !== Opcode.JUMPIFNOTLT && header.opcode !== Opcode.JUMPIFNOTLE) ||
        (select.jumpTarget !== body.pc && select.jumpTarget !== header.pc) || !pollingHeads.has(header.pc) || header.aux === undefined ||
        header.jumpTarget === undefined || header.jumpTarget <= body.pc || incoming.has(select.pc) ||
        covered(select.pc) || covered(header.pc) || covered(body.pc)) continue;
    // Work backwards only inside the entry's incoming straight-line lane.
    // An interior branch target cuts off facts established before it.
    let first = n;
    while (first > 0 && n - first < 8) {
      const previous = ops[first - 1]!;
      if (!scratch.has(previous.opcode) || covered(previous.pc) || previous.jumpTarget !== undefined) break;
      first--;
      if (incoming.has(previous.pc)) break;
    }
    const value = new Map<number, number>();
    for (const op of ops.slice(first, n)) {
      if (op.opcode === Opcode.NOP) continue;
      const k = proto.constants[op.constantIndex ?? -1];
      const x = op.opcode === Opcode.LOADN ? op.d : op.opcode === Opcode.MOVE ? value.get(op.b) :
        k?.kind === "number" ? k.value : undefined;
      if (x !== undefined && Number.isFinite(x)) value.set(op.a, x);
      else value.delete(op.a);
    }
    const left = value.get(header.a), right = value.get(header.aux);
    if (left === undefined || right === undefined ||
        !(header.opcode === Opcode.JUMPIFNOTLT ? left < right : left <= right)) continue;
    const code = proto.code.slice();
    code[select.pc] = encodeAd(Opcode.JUMP, 0, 0);
    const instructions = decodeCodeStream(code, proto.constants.length);
    for (const [i, op] of instructions.entries()) op.originalPc = ops[i]!.originalPc ?? op.pc;
    return { ...proto, code, instructions };
  }
  return proto;
}
