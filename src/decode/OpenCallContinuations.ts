import { decodeCodeStream, type DecodedInstruction } from "./DecodedInstruction.js";
import { encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

function pureChoice(i: DecodedInstruction): boolean {
  return i.opcode === Opcode.JUMPIF || i.opcode === Opcode.JUMPIFNOT;
}

function incoming(ops: readonly DecodedInstruction[]): Map<number, number[]> {
  const result = new Map<number, number[]>();
  for (const i of ops) {
    if (i.jumpTarget === undefined) continue;
    const entries = result.get(i.jumpTarget);
    if (entries) entries.push(i.pc);
    else result.set(i.jumpTarget, [i.pc]);
  }
  return result;
}

function replaceSelectors(proto: Prototype, edits: ReadonlyMap<number, number>): Prototype {
  if (!edits.size) return proto;
  const code = proto.code.slice();
  for (const [from, to] of edits) code[from] = encodeAd(Opcode.JUMP, 0, to - from - 1);
  const instructions = decodeCodeStream(code, proto.constants.length);
  for (const [idx, i] of instructions.entries()) i.originalPc = proto.instructions[idx]!.originalPc ?? i.pc;
  return { ...proto, code, instructions };
}

/** Share only an identical fixed-input/open-result producer with one common open
 * consumer. Neither the producer nor the consumer may be moved or closed. */
export function shareDirectOpenCallArms(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length) return proto;
  const ops = proto.instructions;
  const edits = new Map<number, number>();
  let edges: ReturnType<typeof incoming> | undefined;
  let pinned: DecodedInstruction[] | undefined;
  for (let n = 0; n + 4 < ops.length; n++) {
    const [test, x, skip, y, use] = [ops[n]!, ops[n+1]!, ops[n+2]!, ops[n+3]!, ops[n+4]!];
    if (!pureChoice(test) || x.opcode !== Opcode.CALL || x.rawWord !== y.rawWord ||
        x.b < 1 || x.c !== 0 || skip.opcode !== Opcode.JUMP ||
        skip.jumpTarget !== use.pc || test.jumpTarget !== y.pc ||
        use.opcode !== Opcode.CALL || use.b !== 0 || use.a >= x.a) continue;
    edges ??= incoming(ops);
    pinned ??= ops.filter(i => i.jumpTarget !== undefined &&
      (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT));
    if (edges.has(x.pc) || edges.has(skip.pc) ||
        edges.get(y.pc)?.length !== 1 || edges.get(use.pc)?.length !== 1 ||
        pinned.some(i => i.pc <= use.pc && i.jumpTarget! >= test.pc)) continue;
    edits.set(test.pc, y.pc);
  }
  return replaceSelectors(proto, edits);
}

/** Share the exact fast and fallback paths at a physical numeric loop header.
 * Only the first, pure selector changes; the native latch and guards are intact. */
export function shareIdenticalNumericFastPrelude(proto: Prototype): Prototype {
  const ops = proto.instructions;
  if (proto.locals.length || proto.feedback.length || !ops.some((i, n) =>
    i.opcode === Opcode.FORNPREP && !!ops[n+1] && pureChoice(ops[n+1]!))) return proto;
  const positions = new Map(ops.map((i, n) => [i.pc, n]));
  const edges = incoming(ops);
  const edits = new Map<number, number>();
  for (const [n, prep] of ops.entries()) {
    if (prep.opcode !== Opcode.FORNPREP || prep.jumpTarget === undefined) continue;
    const choose = ops[n+1];
    if (!choose || !pureChoice(choose) || edges.has(choose.pc) || choose.jumpTarget === undefined) continue;
    const second = positions.get(choose.jumpTarget);
    if (second === undefined || second < n+9 || second > n+18) continue;
    const transfer = ops[second-1]!;
    if (transfer.opcode !== Opcode.JUMP || transfer.jumpTarget === undefined) continue;
    const join = positions.get(transfer.jumpTarget);
    const left = ops.slice(n+2, second-1);
    if (join === undefined || join !== second+left.length+1 || ops[join-1]?.opcode !== Opcode.NOP) continue;
    const right = ops.slice(second, join-1);
    if (!left.some(i => i.opcode === Opcode.FASTCALL1) ||
        !left.every((i, j) => i.rawWord === right[j]!.rawWord && i.aux === right[j]!.aux)) continue;
    const tail = ops[join-1]!;
    const step = ops.slice(join, join+100).find(i =>
      i.opcode === Opcode.FORNLOOP && i.a === prep.a && i.jumpTarget === right[0]!.pc);
    if (!step || step.pc >= prep.jumpTarget) continue;
    function matchesLane(lane: DecodedInstruction[], end: DecodedInstruction, entry: number[]): boolean {
      const allowed = new Map<number, number[]>([[lane[0]!.pc, entry]]);
      for (let j = 0; j < lane.length; j++) {
        const i = lane[j]!;
        if (i.opcode === Opcode.NOP) continue;
        if (i.opcode === Opcode.FASTCALL1) {
          const lookup = lane[j+1], fallback = lane[j+2], land = lane[j+3] ?? end;
          if (lookup?.opcode !== Opcode.GETIMPORT || (lookup.constantIndex === undefined ? undefined : proto.constants[lookup.constantIndex]?.kind) !== "import" ||
              fallback?.opcode !== Opcode.CALL || fallback.a !== lookup.a || fallback.a <= prep.a+2 ||
              fallback.b !== 2 || fallback.c !== 2 || i.b !== fallback.a+1 || i.jumpTarget !== land.pc) return false;
          allowed.set(land.pc, [i.pc]);
          j += 2;
          continue;
        }
        if (i.a <= prep.a+2 || (i.opcode !== Opcode.GETUPVAL &&
            i.opcode !== Opcode.GETTABLEN && (i.opcode !== Opcode.LOADB || i.c !== 0))) return false;
      }
      return [...lane, end].every(i => {
        const actual = edges.get(i.pc) ?? [], expected = allowed.get(i.pc) ?? [];
        return actual.length === expected.length && actual.every(pc => expected.includes(pc));
      });
    }
    if (matchesLane(left, transfer, []) && matchesLane(right, tail, [choose.pc, step.pc])) {
      edits.set(choose.pc, right[0]!.pc);
    }
  }
  return replaceSelectors(proto, edits);
}

/** Share just the fixed-input producer, not either branch's choice of callee.
 * NAMECALL and its adjacent open CALL must remain a single protocol. */
export function shareOpenProducerBeforeNamecall(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length) return proto;
  const ops = proto.instructions;
  const edits = new Map<number, number>();
  let edges: ReturnType<typeof incoming> | undefined;
  let pinned: DecodedInstruction[] | undefined;
  const isNamecall = (i: DecodedInstruction) => i.opcode === Opcode.NAMECALL || i.opcode === Opcode.NAMECALLUDATA;
  for (let n = 4; n + 1 < ops.length; n++) {
    const method = ops[n]!, consume = ops[n+1]!, canonical = ops[n-1]!;
    if (method.opcode !== Opcode.NAMECALL || consume.opcode !== Opcode.CALL ||
        consume.a !== method.a || consume.b !== 0 ||
        canonical.opcode !== Opcode.CALL || canonical.c !== 0 ||
        canonical.b !== 1 || canonical.a !== consume.a+2 || isNamecall(ops[n-2]!)) continue;
    // The cloned suffix is an open CALL followed by a plain forward jump
    // around the other copy to the shared NAMECALL packet.
    for (let j = n-3; j >= Math.max(1,n-10); j--) {
      const transfer = ops[j]!, clone = ops[j-1]!;
      if (transfer.opcode !== Opcode.JUMP || transfer.jumpTarget !== method.pc ||
          clone.rawWord !== canonical.rawWord || (j > 1 && isNamecall(ops[j-2]!))) continue;
      edges ??= incoming(ops);
      pinned ??= ops.filter(i => i.jumpTarget !== undefined &&
        (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT));
      if (edges.has(clone.pc) || edges.has(transfer.pc) || edges.has(canonical.pc) ||
          edges.get(method.pc)?.length !== 1 || edges.has(consume.pc) ||
          pinned.some(i => i.pc <= consume.pc && i.jumpTarget! >= clone.pc)) continue;
      edits.set(clone.pc, canonical.pc);
      break;
    }
  }
  return replaceSelectors(proto, edits);
}
