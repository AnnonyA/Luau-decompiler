import { buildControlFlowGraph, type BasicBlock } from "../cfg/ControlFlowGraph.js";
import { decodeCodeStream } from "./DecodedInstruction.js";
import { CaptureType, encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

const truth = (o: Opcode) => o === Opcode.JUMPIF || o === Opcode.JUMPIFNOT;
const ordered = (o: Opcode) => o === Opcode.JUMPIFLE || o === Opcode.JUMPIFNOTLE ||
  o === Opcode.JUMPIFLT || o === Opcode.JUMPIFNOTLT;

/** A peeled comparison can enter a shared loop body through straight
 * register copies instead of the real header. The header may select two
 * copies of the same preparation. Redirect only when both ordered MOVE
 * sequences transfer the entire entry state identically before that body. */
export function shareCopiedMoveCycleEntry(p: Prototype): Prototype {
  const ops = p.instructions;
  if (p.locals.length || p.feedback.length || ops.length > 4096 ||
      !ops.some(i => ordered(i.opcode))) return p;
  const cfg = buildControlFlowGraph(p);
  const blocks = cfg.blocks;
  const pinned = new Set<number>();
  for (const i of ops) if (i.jumpTarget !== undefined &&
    (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)) {
    for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
  }
  const refs = new Set(ops.flatMap(i => i.capture?.type === CaptureType.REF ? [i.capture.source] : []));
  const predecessors = (b: BasicBlock) => b.predecessors.filter(id => !blocks[id]!.unreachable);

  function packet(b: BasicBlock): number[] | undefined {
    const state = Array.from({length: p.maxStackSize}, (_, i) => i);
    let moves = 0;
    for (const [index, op] of b.instructions.entries()) {
      if (index >= 9 || pinned.has(op.pc)) return undefined;
      if (op.opcode === Opcode.NOP ||
          (index === b.instructions.length - 1 && (op.opcode === Opcode.JUMP || op.opcode === Opcode.JUMPX))) continue;
      if (op.opcode !== Opcode.MOVE || refs.has(op.a) || refs.has(op.b) ||
          state[op.a] === undefined || state[op.b] === undefined) return undefined;
      state[op.a] = state[op.b]!;
      moves++;
    }
    return moves >= 2 ? state : undefined;
  }
  // Do not count a later invocation of the same inner region on a
  // different iteration of an enclosing native for-loop as its backedge.
  function reachesHeader(body: number, header: number, cold: number): boolean {
    const queue = [body], seen = new Set<number>();
    for (let index = 0; index < queue.length && seen.size < 256; index++) {
      const id = queue[index]!;
      if (id === header) return true;
      if (id === cold || seen.has(id)) continue;
      seen.add(id);
      const block = blocks[id]!;
      const last = block.instructions.at(-1)?.opcode;
      if (last !== Opcode.FORNLOOP && last !== Opcode.FORGLOOP) queue.push(...block.successors);
    }
    return false;
  }
  for (const cold of blocks) {
    const first = cold.instructions[0];
    const [guard] = predecessors(cold);
    if (cold.unreachable || first?.opcode !== Opcode.MOVE || first.width !== 1 ||
        cold.successors.length !== 1 || predecessors(cold).length !== 1 || guard === undefined) continue;
    const test = blocks[guard]!.instructions.at(-1);
    if (!test || !ordered(test.opcode)) continue;
    const to = cold.successors[0]!;
    const after = blocks[to]!;
    const expected = packet(cold);
    if (!expected || !after.instructions.some(i => i.call)) continue;
    for (const arm of predecessors(after)) {
      if (arm === cold.id) continue;
      const a = blocks[arm]!;
      const [headId] = predecessors(a);
      if (headId === undefined || predecessors(a).length !== 1) continue;
      const head = blocks[headId]!, select = head.instructions[0];
      if (head.instructions.length !== 1 || !select || !truth(select.opcode) || pinned.has(select.pc) ||
          head.successors.length !== 2 || !head.successors.includes(arm)) continue;
      const armsMatch = head.successors.every(id => {
        const b = blocks[id]!;
        if (id === cold.id || b.unreachable || b.successors.length !== 1 || b.successors[0] !== to ||
            predecessors(b).length !== 1 || predecessors(b)[0] !== headId) return false;
        const result = packet(b);
        return result?.every((slot, i) => slot === expected[i]) ?? false;
      });
      const distance = select.pc - first.pc - 1;
      if (!armsMatch || distance < -32768 || distance > 32767 ||
          !reachesHeader(to, headId, cold.id)) continue;

      const code = p.code.slice();
      code[first.pc] = encodeAd(Opcode.JUMP, 0, distance);
      const origins = new Map(ops.map(i => [i.pc, i.originalPc ?? i.pc]));
      const instructions = decodeCodeStream(code, p.constants.length)
        .map(i => ({...i, originalPc: origins.get(i.pc)}));
      return {...p, code, instructions};
    }
  }
  return p;
}
