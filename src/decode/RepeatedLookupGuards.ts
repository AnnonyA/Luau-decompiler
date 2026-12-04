import {buildControlFlowGraph, type BasicBlock} from "../cfg/ControlFlowGraph.js";
import {computeLiveness} from "../dataflow/Liveness.js";
import {decodeCodeStream, type DecodedInstruction} from "./DecodedInstruction.js";
import {CaptureType, encodeAd, isFastCall, Opcode} from "./Opcode.js";
import type {Prototype} from "./Prototype.js";

/** A repeated truthiness guard may choose between a saved global read
 * and the exact same read in the other lane. If the test is immutable over
 * the read and neither route does anything else, retain one read at the
 * original point. In particular, avoid splitting the private record and
 * its open vararg tail around the synthetic diamond. */
export function shareRepeatedLookupGuards(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length || proto.instructions.length > 4096) return proto;
  const code = proto.instructions;
  const guards = code.filter(i => i.opcode === Opcode.JUMPIF || i.opcode === Opcode.JUMPIFNOT);
  if (guards.length < 2 || !code.some(i => i.opcode === Opcode.GETVARARGS && i.b === 0) ||
      !code.some(i => i.opcode === Opcode.SETLIST && i.c === 0)) return proto;
  const cfg = buildControlFlowGraph(proto);
  const effectfulTargets = code.flatMap(i => i.jumpTarget !== undefined &&
    (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)
    ? [[i.pc, i.jumpTarget] as const] : []);
  const captured = new Set(code.flatMap(i => i.capture?.type === CaptureType.REF ? [i.capture.source] : []));
  const active = (b: BasicBlock | undefined): DecodedInstruction[] =>
    b?.instructions.filter(i => i.opcode !== Opcode.NOP && i.opcode !== Opcode.JUMP) ?? [];
  const block = (id: number | undefined): BasicBlock | undefined => id === undefined ? undefined : cfg.blocks[id];
  const lookup = (i: DecodedInstruction | undefined): boolean => !!i &&
    (i.opcode === Opcode.GETGLOBAL || i.opcode === Opcode.GETIMPORT);
  const straight = (b: BasicBlock | undefined, from: number, to: number): boolean =>
    !!b && !b.unreachable && b.predecessors.length === 1 && b.predecessors[0] === from &&
    b.successors.length === 1 && b.successors[0] === to &&
    b.instructions.every(i => i.jumpTarget === undefined || i.opcode === Opcode.JUMP);
  let rewritten: Uint32Array | undefined;
  let live: ReturnType<typeof computeLiveness> | undefined;
  for (const origin of cfg.blocks) {
    const test = origin.instructions.at(-1);
    if (origin.unreachable || !test ||
        (test.opcode !== Opcode.JUMPIF && test.opcode !== Opcode.JUMPIFNOT) || captured.has(test.a)) continue;
    const prepared = block(origin.fallthrough), repeat = block(origin.branch);
    if (!prepared || !repeat || repeat === origin || !straight(prepared, origin.id, repeat.id) ||
        repeat.predecessors.length !== 2 || !repeat.predecessors.includes(origin.id) ||
        !repeat.predecessors.includes(prepared.id)) continue;
    const [old] = active(prepared), [again] = active(repeat);
    if (!lookup(old) || active(prepared).length !== 1 || active(repeat).length !== 1 ||
        again?.opcode !== test.opcode || again.a !== test.a || !old ||
        old.a === test.a || captured.has(old.a)) continue;
    const copied = block(repeat.fallthrough), fresh = block(repeat.branch);
    const join = block(copied?.successors[0]);
    if (!copied || !fresh || !join || copied === fresh || join === origin || join === repeat ||
        join.predecessors.length !== 2 || !straight(copied, repeat.id, join.id) ||
        !straight(fresh, repeat.id, join.id)) continue;
    const [move] = active(copied), [next] = active(fresh);
    if (move?.opcode !== Opcode.MOVE || move.b !== old.a || !lookup(next) ||
        active(copied).length !== 1 || active(fresh).length !== 1 ||
        !next || move.a !== next.a || move.a === old.a || move.a === test.a ||
        captured.has(move.a) || old.opcode !== next.opcode || old.aux !== next.aux ||
        old.b !== next.b || old.c !== next.c) continue;
    const [arg, pack, call, store, tail, sink, ret] = active(join);
    if (active(join).length !== 7 || arg?.opcode !== Opcode.LOADK || arg.a !== move.a + 1 ||
        pack?.opcode !== Opcode.GETVARARGS || pack.a !== move.a + 2 || pack.b !== 0 ||
        call?.opcode !== Opcode.CALL || call.a !== move.a || call.b !== 0 || call.c !== 2 ||
        !store || ![Opcode.SETTABLE, Opcode.SETTABLEKS].includes(store.opcode) ||
        store.a !== call.a || store.b >= call.a ||
        (store.opcode === Opcode.SETTABLE && (store.c >= call.a || store.c === store.b)) ||
        tail?.opcode !== Opcode.GETVARARGS || tail.b !== 0 || tail.a <= store.b ||
        sink?.opcode !== Opcode.SETLIST || sink.a !== store.b || sink.b !== tail.a || sink.c !== 0 || sink.aux !== 1 ||
        ret?.opcode !== Opcode.RETURN || ret.a !== store.b || ret.b !== 2) continue;
    // The scratch can survive neither a real later static observation nor a
    // dynamic-top use outside the verified adjacent GETVARARGS consumers.
    live ??= computeLiveness(cfg);
    if (live.liveIn[join.id]?.has(old.a) ||
        effectfulTargets.some(([start, end]) =>
          [test.pc, old.pc, again.pc, move.pc, next.pc].some(pc => pc >= start && pc <= end))) continue;
    const offset = fresh.startPc - test.pc - 1;
    if (offset < -32768 || offset > 32767) continue;
    rewritten ??= proto.code.slice();
    rewritten[test.pc] = encodeAd(Opcode.JUMP, 0, offset);
  }
  if (!rewritten) return proto;
  const originalPc = new Map(code.map(i => [i.pc, i.originalPc ?? i.pc]));
  const instructions = decodeCodeStream(rewritten, proto.constants.length);
  for (const i of instructions) i.originalPc = originalPc.get(i.pc) ?? i.pc;
  return {...proto, code: rewritten, instructions};
}
