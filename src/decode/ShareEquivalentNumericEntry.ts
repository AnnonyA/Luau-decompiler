import { buildControlFlowGraph } from "../cfg/ControlFlowGraph.js";
import { decodeCodeStream } from "./DecodedInstruction.js";
import { encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

const sameWord = new Set([
  Opcode.GETTABLE, Opcode.GETTABLEKS, Opcode.GETTABLEN, Opcode.GETUPVAL,
  Opcode.LOADNIL, Opcode.LOADN, Opcode.LOADK, Opcode.LOADKX, Opcode.MOVE,
  // Offset computation in indexed copies. ADD is not assumed pure:
  // matching its whole word keeps its ordered operands and one effect.
  Opcode.ADD, Opcode.MINUS,
  // Exit suffixes may each write the same entry. Share the path, not
  // the effect: a selected zero-trip or exhausted exit still writes once.
  Opcode.SETTABLE,
]);
const sameTest = new Set([
  Opcode.JUMPIF, Opcode.JUMPIFNOT,
  Opcode.JUMPIFEQ, Opcode.JUMPIFLE, Opcode.JUMPIFLT,
  Opcode.JUMPIFNOTEQ, Opcode.JUMPIFNOTLE, Opcode.JUMPIFNOTLT,
  Opcode.JUMPXEQKNIL, Opcode.JUMPXEQKB, Opcode.JUMPXEQKN, Opcode.JUMPXEQKS,
]);

/** A peeled first trip can select between two physical copies of the
 * header, while the numeric step enters only one copy. If both branches
 * execute the same instructions, including any effectful reads or tests,
 * the pure register-truth selector can enter that header directly.
 * Equivalence ends at identical PCs, not merely at matching exit kinds.
 */
export function shareEquivalentNumericEntry(proto: Prototype): Prototype {
  const ops = proto.instructions;
  if (proto.locals.length || proto.feedback.length || ops.length > 8192 ||
      !ops.some(op => op.opcode === Opcode.FORNPREP) ||
      !ops.some(op => op.opcode === Opcode.FORNLOOP)) return proto;

  const at = new Map(ops.map(op => [op.pc, op]));
  const { blocks } = buildControlFlowGraph(proto);
  const steps = blocks.filter(b => !b.unreachable && b.instructions.at(-1)?.opcode === Opcode.FORNLOOP);
  const edits = new Map<number, number>();
  const start = (id: number | undefined) => blocks[id ?? -1]?.startPc;

  function skip(pc: number | undefined): number | undefined {
    for (let count = 0; pc !== undefined && count < 8; count++) {
      const op = at.get(pc);
      if (!op) return;
      if (op.opcode === Opcode.NOP) pc += op.width;
      else if (op.opcode === Opcode.JUMP || op.opcode === Opcode.JUMPX) pc = op.jumpTarget;
      else return pc;
    }
  }

  function equivalent(first: number, second: number): boolean {
    const work: [number | undefined, number | undefined][] = [[first, second]];
    for (let i = 0; i < work.length; i++) {
      if (i >= 32) return false;
      const [a, b] = work[i]!;
      const left = skip(a), right = skip(b);
      if (left === undefined || right === undefined) return false;
      if (left === right) continue;
      const x = at.get(left)!, y = at.get(right)!;
      if (x.opcode !== y.opcode || x.aux !== y.aux) return false;
      if (sameTest.has(x.opcode)) {
        // Branch offsets may differ; opcode, register, and auxiliary
        // comparison operands must match. Both outcomes need a proof.
        if (x.jumpTarget === undefined || y.jumpTarget === undefined ||
            (x.rawWord & 0xffff) !== (y.rawWord & 0xffff)) return false;
        work.push([x.jumpTarget, y.jumpTarget]);
      } else if (!sameWord.has(x.opcode) || x.rawWord !== y.rawWord) return false;
      work.push([left + x.width, right + y.width]);
    }
    return true;
  }

  for (const preheader of blocks) {
    const prep = preheader.instructions.at(-1);
    if (preheader.unreachable || prep?.opcode !== Opcode.FORNPREP) continue;
    const gate = blocks[preheader.fallthrough ?? -1], test = gate?.instructions[0];
    if (!test || gate.instructions.length !== 1 || gate.predecessors.length !== 1 ||
        gate.predecessors[0] !== preheader.id ||
        (test.opcode !== Opcode.JUMPIF && test.opcode !== Opcode.JUMPIFNOT)) continue;
    const first = start(gate.branch), second = start(gate.fallthrough);
    const exit = skip(start(preheader.branch));
    if (first === undefined || second === undefined || first === second || exit === undefined) continue;
    const candidates = steps.filter(step => {
      const done = start(step.fallthrough);
      return done !== undefined && step.instructions.at(-1)!.a === prep.a &&
        (step.branch === gate.branch || step.branch === gate.fallthrough) && equivalent(exit, done);
    });
    if (candidates.length !== 1) continue;
    const step = candidates[0]!;
    const hot = start(step.branch)!, done = start(step.fallthrough)!;
    const offset = hot - test.pc - 1, exitOffset = done - prep.pc - 1;
    const sharedExit = skip(done) === exit;
    const pinned = (pc: number) => ops.some(op => op.pc < pc && op.jumpTarget !== undefined &&
      op.jumpTarget >= pc && (isFastCall(op.opcode) || op.opcode === Opcode.LOADB ||
        op.opcode === Opcode.FINCONSTRUCT));
    if (offset < -32768 || offset > 32767 || pinned(test.pc) ||
        (!sharedExit && (exitOffset < -32768 || exitOffset > 32767 || pinned(prep.pc)))) continue;
    if (!equivalent(first, second)) continue;
    edits.set(test.pc, encodeAd(Opcode.JUMP, 0, offset));
    // With a proved equivalent exit suffix, the native prep can pick
    // the latch's actual continuation. Do not move any stores or reads
    // ahead of the native loop test (zero-trip evaluation still matters).
    if (!sharedExit) edits.set(prep.pc, encodeAd(Opcode.FORNPREP, prep.a, exitOffset));
  }

  if (!edits.size) return proto;
  const code = proto.code.slice();
  for (const [pc, word] of edits) code[pc] = word;
  const instructions = decodeCodeStream(code, proto.constants.length);
  for (const op of instructions) op.originalPc = at.get(op.pc)?.originalPc ?? op.pc;
  return { ...proto, code, instructions };
}
