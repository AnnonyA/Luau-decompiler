import { buildControlFlowGraph } from "../cfg/ControlFlowGraph.js";
import { computeDominators } from "../cfg/Dominators.js";
import { findNaturalLoops } from "../cfg/NaturalLoops.js";
import { decodeCodeStream } from "./DecodedInstruction.js";
import { CaptureType, encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

const truth = (op: Opcode) => op === Opcode.JUMPIF || op === Opcode.JUMPIFNOT;
const copy = (op: Opcode) => op === Opcode.MOVE || op === Opcode.LOADK || op === Opcode.LOADN ||
  op === Opcode.LOADNIL;

/** A numeric iteration may have two ways to produce an operand, followed
 * by copies of the same pure setup for a shared update. Share that setup
 * without touching the prior operand producer or the update itself. */
export function shareCopiedNumericJoin(p: Prototype): Prototype {
  const ops = p.instructions;
  if (p.locals.length || p.feedback.length || ops.length > 4096 ||
      !ops.some(i => i.opcode === Opcode.FORNLOOP)) return p;
  const cfg = buildControlFlowGraph(p);
  const loops = findNaturalLoops(cfg, computeDominators(cfg))
    .filter(loop => loop.kind === "numeric-for" && loop.blocks.length >= 3);
  if (!loops.length) return p;
  const at = new Map(ops.map(i => [i.pc, i]));
  const refs = new Set(ops.flatMap(i => i.capture?.type === CaptureType.REF ? [i.capture.source] : []));
  const pinned = new Set<number>();
  for (const i of ops) if (i.jumpTarget !== undefined &&
    (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)) {
    for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
  }

  function sameSetup(a: number, b: number, members: ReadonlySet<number>): boolean {
    let fuel = 32;
    const next = (pc: number | undefined) => {
      for (let n = 0; pc !== undefined && n < 8; n++) {
        const i = at.get(pc), block = cfg.blockOfPc.get(pc);
        if (!i || block === undefined || !members.has(block) || pinned.has(pc)) return;
        if (i.opcode === Opcode.JUMP || i.opcode === Opcode.JUMPX) pc = i.jumpTarget;
        else if (i.opcode === Opcode.NOP) pc += i.width;
        else return i;
      }
    };
    function pair(x: number, y: number, depth: number): boolean {
      if (--fuel < 0 || depth > 12) return false;
      const xop = next(x), yop = next(y);
      if (!xop || !yop) return false;
      if (xop.pc === yop.pc) return true;
      if (xop.opcode !== yop.opcode) return false;
      // At each paired step both sides hold identical register states.
      // Follow both outcomes of the same non-effectful test.
      if (truth(xop.opcode)) {
        if (xop.a !== yop.a || xop.jumpTarget === undefined || yop.jumpTarget === undefined) return false;
        return pair(xop.jumpTarget, yop.jumpTarget, depth + 1) &&
          pair(xop.pc + xop.width, yop.pc + yop.width, depth + 1);
      }
      if (!copy(xop.opcode) || xop.rawWord !== yop.rawWord || refs.has(xop.a) ||
          (xop.opcode === Opcode.MOVE && refs.has(xop.b))) return false;
      return pair(xop.pc + xop.width, yop.pc + yop.width, depth + 1);
    }
    return pair(a, b, 0);
  }

  for (const loop of loops.sort((a, b) => a.blocks.length - b.blocks.length)) {
    const members = new Set(loop.blocks);
    for (const id of loop.blocks) {
      if (id === loop.header || id === loop.latch) continue;
      const source = cfg.blocks[id]!;
      const [value, setup] = source.instructions;
      // Keep the branch-local selected value in its original slot.
      if (value?.opcode !== Opcode.LOADK || setup?.opcode !== Opcode.LOADK ||
          setup.width !== 1 || value.a === setup.a) continue;
      for (const to of loop.blocks) {
        if (to === loop.header || to === loop.latch) continue;
        const target = cfg.blocks[to]!;
        const first = target.instructions[0];
        if (first?.opcode !== Opcode.LOADK || first.rawWord !== setup.rawWord || first.pc >= setup.pc ||
            !target.predecessors.some(pred => members.has(pred) &&
              truth(cfg.blocks[pred]!.instructions.at(-1)?.opcode ?? Opcode.NOP))) continue;
        const distance = first.pc - setup.pc - 1;
        if (distance < -32768 || !sameSetup(setup.pc, first.pc, members)) continue;
        const code = p.code.slice();
        code[setup.pc] = encodeAd(Opcode.JUMP, 0, distance);
        const origins = new Map(ops.map(i => [i.pc, i.originalPc ?? i.pc]));
        const instructions = decodeCodeStream(code, p.constants.length)
          .map(i => ({...i, originalPc: origins.get(i.pc)}));
        return {...p, code, instructions};
      }
    }
  }
  return p;
}
