import { buildControlFlowGraph } from "../cfg/ControlFlowGraph.js";
import { decodeCodeStream } from "./DecodedInstruction.js";
import { CaptureType, encodeAbc, encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

const truth = (op: Opcode) => op === Opcode.JUMPIF || op === Opcode.JUMPIFNOT;
const identical = new Set([
  Opcode.GETVARARGS, Opcode.SETLIST, Opcode.GETIMPORT, Opcode.GETGLOBAL,
  Opcode.GETTABLE, Opcode.GETTABLEKS, Opcode.GETTABLEN, Opcode.GETUPVAL,
  Opcode.MOVE, Opcode.LOADK, Opcode.LOADKX, Opcode.LOADN, Opcode.LOADNIL,
]);

/** A keyed field followed by identical vararg fills need not split the
 * lifetime of its table. Remove the selector only if the two continuations
 * perform the same operations, on the same operand slots, in the same
 * order and meet with the exact same state. */
export function shareIdenticalVarargLanes(proto: Prototype): Prototype {
  const ops = proto.instructions;
  if (!proto.isVararg || proto.locals.length || proto.feedback.length ||
      ops.length > 2048 || !ops.some(i => i.opcode === Opcode.SETLIST && i.c === 0)) return proto;
  const cfg = buildControlFlowGraph(proto), at = new Map(ops.map(i => [i.pc, i]));
  const pinned = new Set<number>();
  for (const i of ops) {
    if (i.jumpTarget !== undefined &&
      (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)) {
      for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
    }
  }

  function match(left: number, right: number): boolean {
    let fuel = 40;
    const step = (pc: number) => {
      for (let n = 0; n < 8; n++) {
        const i = at.get(pc);
        if (!i || pinned.has(pc)) return undefined;
        if ((i.opcode === Opcode.JUMP || i.opcode === Opcode.JUMPX) && i.jumpTarget !== undefined) pc = i.jumpTarget;
        else if (i.opcode === Opcode.NOP) pc += i.width;
        else return i;
      }
    };
    function pair(a: number, b: number): boolean {
      if (--fuel < 0) return false;
      const x = step(a), y = step(b);
      if (!x || !y || x.opcode !== y.opcode) return false;
      if (x.pc === y.pc) return true;
      if (truth(x.opcode)) {
        return x.a === y.a && x.jumpTarget !== undefined && y.jumpTarget !== undefined &&
          pair(x.jumpTarget, y.jumpTarget) && pair(x.pc + x.width, y.pc + y.width);
      }
      // Matched effects are executed once, on either equivalent path.
      // Do not step past polls, capture/close operations or other control.
      return identical.has(x.opcode) && x.rawWord === y.rawWord && x.aux === y.aux &&
        pair(x.pc + x.width, y.pc + y.width);
    }
    return pair(left, right);
  }

  for (const block of cfg.blocks) {
    const guard = block.instructions.at(-1), store = block.instructions.at(-2);
    if (block.unreachable || !guard || !truth(guard.opcode) || pinned.has(guard.pc) ||
        !store || (store.opcode !== Opcode.SETTABLE && store.opcode !== Opcode.SETTABLEKS) ||
        guard.jumpTarget === undefined) continue;
    const a = at.get(guard.pc + guard.width), b = at.get(guard.jumpTarget);
    if (!a || !b || a === b || a.opcode !== Opcode.GETVARARGS ||
        a.b !== 0 || a.rawWord !== b.rawWord || a.a <= store.b) continue;
    const pa = at.get(a.pc + a.width), pb = at.get(b.pc + b.width);
    if (pa?.opcode !== Opcode.SETLIST || pa.a !== store.b || pa.b !== a.a ||
        pa.c !== 0 || pa.aux !== 1 || pa.rawWord !== pb?.rawWord || pa.aux !== pb?.aux) continue;
    if (!match(a.pc, b.pc)) continue;

    const code = proto.code.slice();
    code[guard.pc] = encodeAbc(Opcode.NOP, 0, 0, 0);
    const original = new Map(ops.map(i => [i.pc, i.originalPc ?? i.pc]));
    const instructions = decodeCodeStream(code, proto.constants.length)
      .map(i => ({...i, originalPc: original.get(i.pc)}));
    return {...proto, code, instructions};
  }
  return proto;
}

/** Preserve both independently computed producers, but give the shared
 * table fill one keyed write and one adjacent open vararg input. */
export function shareOpenVarargFill(proto: Prototype): Prototype {
  const ops = proto.instructions;
  if (!proto.isVararg || proto.locals.length || proto.feedback.length ||
      ops.length > 2048 || !ops.some(i => i.opcode === Opcode.SETLIST && i.c === 0)) return proto;
  const cfg = buildControlFlowGraph(proto);
  const targets = new Set<number>(), pinned = new Set<number>(), refs = new Set<number>();
  for (const i of ops) {
    if (i.capture?.type === CaptureType.REF) refs.add(i.capture.source);
    if (i.jumpTarget === undefined) continue;
    targets.add(i.jumpTarget);
    if (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)
      for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
  }
  let code: Uint32Array | undefined;
  for (const join of cfg.blocks) {
    const fill = join.instructions[0];
    if (join.unreachable || join.predecessors.length !== 2 || fill?.opcode !== Opcode.SETLIST ||
        fill.c !== 0 || fill.aux !== 1 || fill.b <= fill.a || pinned.has(fill.pc) ||
        [...refs].some(r => r >= fill.b)) continue;
    const packet = (id: number) => {
      const block = cfg.blocks[id]!, last = block.instructions.at(-1);
      if (block.unreachable || block.successors.length !== 1 || block.successors[0] !== join.id) return;
      const jump = last?.opcode === Opcode.JUMP && last.jumpTarget === fill.pc;
      const pack = jump ? block.instructions.at(-2) : last;
      const store = block.instructions.at(jump ? -3 : -2);
      if (pack?.opcode !== Opcode.GETVARARGS || pack.b !== 0 || pack.a !== fill.b ||
          store?.opcode !== Opcode.SETTABLE || store.b !== fill.a || store.pc + store.width !== pack.pc ||
          pack.pc + pack.width !== (jump ? last!.pc : fill.pc) ||
          pinned.has(store.pc) || pinned.has(pack.pc) || targets.has(pack.pc) ||
          (jump && (pinned.has(last!.pc) || targets.has(last!.pc)))) return;
      return {store, pack, jump};
    };
    const a = packet(join.predecessors[0]!), b = packet(join.predecessors[1]!);
    if (!a || !b || a.jump === b.jump || a.store.rawWord !== b.store.rawWord ||
        a.pack.rawWord !== b.pack.rawWord) continue;
    const [copy, home] = a.jump ? [a, b] : [b, a];
    const distance = home.store.pc - copy.store.pc - 1;
    if (distance < -32768 || distance > 32767 ||
        (code && (code[copy.store.pc] !== copy.store.rawWord || code[home.store.pc] !== home.store.rawWord))) continue;
    code ??= proto.code.slice();
    code[copy.store.pc] = encodeAd(Opcode.JUMP, 0, distance);
  }
  if (!code) return proto;
  const original = new Map(ops.map(i => [i.pc, i.originalPc ?? i.pc]));
  const instructions = decodeCodeStream(code, proto.constants.length)
    .map(i => ({...i, originalPc: original.get(i.pc)}));
  return {...proto, code, instructions};
}
