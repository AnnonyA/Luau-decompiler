import { buildControlFlowGraph, type BasicBlock } from "../cfg/ControlFlowGraph.js";
import { decodeCodeStream } from "./DecodedInstruction.js";
import { encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

/** Keep an open call chain attached to the list that consumes its dynamic top.
 * Identical packets can share their instructions, but each edge keeps its own
 * setup of the function and argument registers, with effects in the same order. */
export function shareOpenCallListJoin(proto: Prototype): Prototype {
  const ops = proto.instructions;
  if (proto.locals.length || proto.feedback.length || ops.length > 8192 ||
      !ops.some(i => i.opcode === Opcode.SETLIST && i.c === 0 && i.a < i.b) ||
      !ops.some((i, index) => i.opcode === Opcode.CALL && i.b > 0 && i.c === 0 &&
        ops[index + 1]?.opcode === Opcode.CALL && ops[index + 1]?.b === 0 &&
        ops[index + 1]?.c === 0)) return proto;

  const cfg = buildControlFlowGraph(proto);
  const targets = new Set<number>(), pinned = new Set<number>();
  for (const i of ops) {
    if (i.jumpTarget === undefined) continue;
    targets.add(i.jumpTarget);
    if (isFastCall(i.opcode) || i.opcode === Opcode.FINCONSTRUCT || i.opcode === Opcode.LOADB) {
      for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
    }
  }

  let code: Uint32Array | undefined;
  for (const join of cfg.blocks) {
    const sink = join.instructions[0];
    if (join.unreachable || sink?.opcode !== Opcode.SETLIST || sink.c !== 0 ||
        sink.a >= sink.b || pinned.has(sink.pc) || join.predecessors.length !== 2) continue;

    const packet = (block: BasicBlock) => {
      if (block.unreachable || block.successors.length !== 1 || block.successors[0] !== join.id) return;
      const last = block.instructions.at(-1);
      if (last?.opcode === Opcode.JUMPBACK || last?.opcode === Opcode.JUMPX) return;
      const jump = last?.opcode === Opcode.JUMP;
      const end = block.instructions.length - (jump ? 1 : 0);
      const producer = block.instructions[end - 2];
      const forward = block.instructions[end - 1];
      if (producer?.opcode !== Opcode.CALL || producer.b === 0 || producer.c !== 0 ||
          forward?.opcode !== Opcode.CALL || forward.a !== sink.b || forward.b !== 0 ||
          forward.c !== 0 || producer.a <= forward.a || targets.has(forward.pc) ||
          pinned.has(producer.pc) || pinned.has(forward.pc) || (jump && pinned.has(last!.pc))) return;
      return { producer, forward, jump };
    };
    const a = packet(cfg.blocks[join.predecessors[0]!]!);
    const b = packet(cfg.blocks[join.predecessors[1]!]!);
    if (!a || !b || a.producer.rawWord !== b.producer.rawWord ||
        a.forward.rawWord !== b.forward.rawWord) continue;
    const [home, copy] = a.jump !== b.jump ? (a.jump ? [b, a] : [a, b]) :
      a.producer.pc < b.producer.pc ? [a, b] : [b, a];
    const offset = home.producer.pc - copy.producer.pc - 1;
    if (offset < -32768 || offset > 32767) continue;
    code ??= proto.code.slice();
    code[copy.producer.pc] = encodeAd(Opcode.JUMP, 0, offset);
  }
  if (!code) return proto;
  const instructions = decodeCodeStream(code, proto.constants.length);
  const origins = new Map(ops.map(i => [i.pc, i.originalPc ?? i.pc]));
  for (const i of instructions) i.originalPc = origins.get(i.pc) ?? i.pc;
  return {...proto, code, instructions};
}
