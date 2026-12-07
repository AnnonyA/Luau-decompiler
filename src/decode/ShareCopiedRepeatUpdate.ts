import { buildControlFlowGraph } from "../cfg/ControlFlowGraph.js";
import { decodeCodeStream } from "./DecodedInstruction.js";
import { encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

const arithmetic = new Set([
  Opcode.ADD, Opcode.SUB, Opcode.MUL, Opcode.DIV, Opcode.IDIV, Opcode.MOD, Opcode.POW,
]);

/** A duplicate first-trip update may enter a repeat's shared test directly,
 * bypassing the header targeted by JUMPBACK. Redirect only the identical
 * suffix; keep the first-trip setup and the update's effects in their order. */
export function shareCopiedRepeatUpdate(proto: Prototype): Prototype {
  const ops = proto.instructions;
  if (proto.locals.length || proto.feedback.length || ops.length > 8192 ||
      !ops.some(i => i.opcode === Opcode.JUMPBACK) ||
      !ops.some(i => i.opcode === Opcode.SETUPVAL)) return proto;
  const cfg = buildControlFlowGraph(proto);
  const pinned = new Set<number>(), targets = new Set<number>();
  for (const i of ops) {
    if (i.jumpTarget === undefined) continue;
    targets.add(i.jumpTarget);
    if (isFastCall(i.opcode) || i.opcode === Opcode.FINCONSTRUCT || i.opcode === Opcode.LOADB) {
      for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
    }
  }

  let code: Uint32Array | undefined;
  for (const latch of cfg.blocks) {
    const back = latch.instructions[0];
    if (latch.unreachable || latch.instructions.length !== 1 ||
        back?.opcode !== Opcode.JUMPBACK || latch.predecessors.length !== 1 ||
        latch.successors.length !== 1 || pinned.has(back.pc)) continue;

    const header = cfg.blocks[latch.successors[0]!]!;
    const tail = cfg.blocks[latch.predecessors[0]!]!;
    if (new Set([header.id, tail.id, latch.id]).size !== 3 ||
        header.instructions.length !== 3 || header.successors.length !== 1 ||
        header.successors[0] !== tail.id || tail.successors.length !== 2 ||
        !tail.successors.includes(latch.id) || tail.successors.includes(header.id) ||
        tail.predecessors.length !== 2 || !tail.predecessors.includes(header.id)) continue;
    const [read, literal, operation] = header.instructions;
    if (read?.opcode !== Opcode.GETUPVAL || !literal || !operation ||
        ![Opcode.LOADN, Opcode.LOADK, Opcode.LOADKX].includes(literal.opcode) ||
        !arithmetic.has(operation.opcode) || operation.b !== read.a || operation.c !== literal.a ||
        literal.a === read.a || header.instructions.some(i => pinned.has(i.pc)) ||
        !tail.instructions.some(i => i.opcode === Opcode.SETUPVAL && i.b === read.b)) continue;

    const clone = cfg.blocks[tail.predecessors.find(id => id !== header.id)!]!;
    const jump = clone.instructions.at(-1);
    if (clone.unreachable || clone.id === tail.id || clone.id === latch.id ||
        clone.successors.length !== 1 || clone.successors[0] !== tail.id ||
        jump?.opcode !== Opcode.JUMP || pinned.has(jump.pc) ||
        clone.instructions.length < 4) continue;
    const packet = clone.instructions.slice(-4, -1);
    if (packet.some((i, index) => {
      const home = header.instructions[index]!;
      return i.rawWord !== home.rawWord || i.aux !== home.aux || pinned.has(i.pc) ||
        (index > 0 && targets.has(i.pc));
    })) continue;
    const first = packet[0]!;
    const offset = header.startPc - first.pc - 1;
    if (offset < -32768 || offset > 32767) continue;
    code ??= proto.code.slice();
    // GETUPVAL is one word; preserve the other instructions as unreachable
    // so span/line provenance and any unrelated jump offsets stay intact.
    code[first.pc] = encodeAd(Opcode.JUMP, 0, offset);
  }
  if (!code) return proto;
  const instructions = decodeCodeStream(code, proto.constants.length);
  const origins = new Map(ops.map(i => [i.pc, i.originalPc ?? i.pc]));
  for (const i of instructions) i.originalPc = origins.get(i.pc) ?? i.pc;
  return {...proto, code, instructions};
}
