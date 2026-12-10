import { buildControlFlowGraph } from "../cfg/ControlFlowGraph.js";
import { computeDominators } from "../cfg/Dominators.js";
import { decodeCodeStream } from "./DecodedInstruction.js";
import { encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

/** Keep the original poll on a latch that shares a counter increment
 * with code outside the loop. Give the polled edge its own increment
 * before the same lookup header, without changing any other predecessor. */
export function splitPrivatePolledCounterLatch(proto: Prototype): Prototype {
  const ops = proto.instructions, end = proto.code.length;
  if (proto.locals.length || proto.feedback.length || ops.at(-1)?.opcode !== Opcode.RETURN ||
      ops.some(i => i.jumpTarget === end) || !ops.some(i => i.opcode === Opcode.JUMPBACK)) return proto;
  const cfg = buildControlFlowGraph(proto);
  let dom: ReturnType<typeof computeDominators> | undefined;
  const pinned = ops.flatMap(i => i.jumpTarget !== undefined &&
    (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)
    ? [[i.pc, i.jumpTarget] as const] : []);
  const covered = (pc: number) => pinned.some(([lo, hi]) => lo <= pc && pc <= hi);
  for (const source of cfg.blocks) {
    const poll = source.instructions.at(-1);
    if (source.unreachable || poll?.opcode !== Opcode.JUMPBACK || poll.jumpTarget === undefined ||
        poll.jumpTarget >= poll.pc || source.successors.length !== 1 || covered(poll.pc)) continue;
    const adapter = cfg.blocks[source.successors[0]!]!;
    const [increment, go] = adapter.instructions;
    if (adapter.instructions.length !== 2 || adapter.successors.length !== 1 ||
        increment?.opcode !== Opcode.ADDK || increment.a !== increment.b || go?.opcode !== Opcode.JUMP ||
        covered(increment.pc) || covered(go.pc) || adapter.predecessors.length < 2) continue;
    const head = cfg.blocks[adapter.successors[0]!]!;
    const [read, guard] = head.instructions;
    if (head.instructions.length !== 2 || head.successors.length !== 2 ||
        read?.opcode !== Opcode.GETTABLE || read.c !== increment.a || read.b === increment.a ||
        read.a === increment.a || guard?.opcode !== Opcode.JUMPIFNOT || guard.a !== read.a ||
        covered(read.pc) || covered(guard.pc)) continue;
    dom ??= computeDominators(cfg);
    if (!dom.dominates(head.id, source.id) ||
        !adapter.predecessors.some(id => !cfg.blocks[id]?.unreachable && !dom!.dominates(head.id, id))) continue;
    // The clone remains after the exact original native poll. Reject any
    // path with an open result producer/consumer in the polled block.
    if (source.instructions.some(i => i.call?.argumentCount === "multret" || i.call?.resultCount === "multret" ||
      i.opcode === Opcode.GETVARARGS && i.b === 0 || i.opcode === Opcode.SETLIST && i.c === 0)) continue;
    const step = end - poll.pc - 1, returnOffset = head.startPc - end - 2;
    if (step < 0 || step > 32767 || returnOffset < -32768 || returnOffset > 32767) continue;
    const code = new Uint32Array(end + 2);
    code.set(proto.code);
    code[poll.pc] = encodeAd(Opcode.JUMPBACK, poll.a, step);
    code[end] = increment.rawWord;
    code[end + 1] = encodeAd(Opcode.JUMP, go.a, returnOffset);
    const instructions = decodeCodeStream(code, proto.constants.length);
    for (const [n, i] of instructions.entries()) i.originalPc = ops[n]?.originalPc ??
      (i.pc === end ? increment.originalPc ?? increment.pc : i.pc === end + 1 ? go.originalPc ?? go.pc : i.pc);
    return { ...proto, code, instructions };
  }
  return proto;
}
