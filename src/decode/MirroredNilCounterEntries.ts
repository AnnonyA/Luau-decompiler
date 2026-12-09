import { decodeCodeStream, type DecodedInstruction } from "./DecodedInstruction.js";
import { encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

/** Inlined lookup loops can have two first-entry adapters whose nil checks
 * and arithmetic were copied separately. Retain the recurrent lookup and
 * physical comparison, joining the selector only when both adapters write
 * the same cells in the same order and have identical exits. */
export function shareMirroredNilCounterEntry(proto: Prototype): Prototype {
  const ops = proto.instructions;
  if (proto.locals.length || proto.feedback.length || ops.length > 1500 ||
      !ops.some(i => i.opcode === Opcode.GETTABLE) ||
      !ops.some(i => i.opcode === Opcode.JUMP && i.jumpTarget !== undefined && i.jumpTarget < i.pc)) return proto;
  const byPc = new Map(ops.map((i, n) => [i.pc, n]));
  const at = (pc: number | undefined) => pc === undefined ? undefined : ops[byPc.get(pc) ?? -1];
  const next = (i: DecodedInstruction) => at(i.pc + i.width);
  const pinned = ops.flatMap(i => i.jumpTarget !== undefined &&
    (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)
    ? [[i.pc, i.jumpTarget] as const] : []);
  const covered = (i: DecodedInstruction) => pinned.some(([lo, hi]) => lo <= i.pc && i.pc <= hi);
  const plain = (i: DecodedInstruction | undefined) => {
    const seen = new Set<number>();
    while (i?.opcode === Opcode.JUMP) {
      if (covered(i) || seen.has(i.pc) || seen.size >= 3) return;
      seen.add(i.pc);
      i = at(i.jumpTarget);
    }
    return i;
  };
  const readLane = (head: DecodedInstruction | undefined) => {
    if (!head) return;
    const cursor = (i: DecodedInstruction | undefined) => i && plain(next(i));
    const increment = next(head), table = cursor(increment), nil = table && next(table), guard = nil && next(nil);
    if (increment?.opcode !== Opcode.ADD || (head.opcode !== Opcode.LOADN && head.opcode !== Opcode.LOADK) ||
        increment.a !== increment.b || increment.c !== head.a || head.a === increment.a ||
        table?.opcode !== Opcode.GETTABLE || table.c !== increment.a || table.b === increment.a ||
        table.a === increment.a || nil?.opcode !== Opcode.LOADNIL || nil.a === table.a ||
        guard?.opcode !== Opcode.JUMPIFEQ || guard.a !== table.a || guard.aux !== nil.a ||
        guard.jumpTarget === undefined || [head, increment, table, nil, guard].some(covered)) return;
    const limit = next(guard);
    if (!limit || (limit.opcode !== Opcode.LOADN && limit.opcode !== Opcode.LOADK) || covered(limit)) return;
    const compare = cursor(limit);
    if (compare?.opcode !== Opcode.JUMPIFLT || compare.a !== table.a || compare.aux !== limit.a ||
        compare.jumpTarget !== guard.jumpTarget || covered(compare)) return;
    return { effects: [head, increment, table, nil, limit], guard, compare, table };
  };
  for (const select of ops) {
    if ((select.opcode !== Opcode.JUMPIF && select.opcode !== Opcode.JUMPIFNOT) ||
        select.jumpTarget === undefined || select.jumpTarget <= select.pc || covered(select)) continue;
    const target = at(select.jumpTarget), left = readLane(next(select)), right = readLane(target);
    if (!left || !right || left.compare !== right.compare || left.table === right.table ||
        left.guard.jumpTarget !== right.guard.jumpTarget ||
        left.effects.some((i, n) => i.rawWord !== right.effects[n]?.rawWord || i.aux !== right.effects[n]?.aux)) continue;
    // A real recurrent fallthrough shares the selected lookup packet.
    // A mere two-arm duplication outside a loop needs no normalization.
    const recurrent = readLane(next(right.compare));
    if (!recurrent || recurrent.table !== right.table || recurrent.compare !== right.compare ||
        recurrent.effects.some((i, n) => i.rawWord !== right.effects[n]?.rawWord || i.aux !== right.effects[n]?.aux)) continue;
    const offset = select.jumpTarget - select.pc - 1;
    if (offset < 0 || offset > 32767) continue;
    const code = proto.code.slice();
    code[select.pc] = encodeAd(Opcode.JUMP, 0, offset);
    const instructions = decodeCodeStream(code, proto.constants.length);
    for (const [n, i] of instructions.entries()) i.originalPc = ops[n]!.originalPc ?? i.pc;
    return { ...proto, code, instructions };
  }
  return proto;
}
