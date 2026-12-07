import { buildControlFlowGraph } from "../cfg/ControlFlowGraph.js";
import { computeDominators } from "../cfg/Dominators.js";
import { findNaturalLoops, followPureJumps } from "../cfg/NaturalLoops.js";
import { computeLiveness } from "../dataflow/Liveness.js";
import { decodeCodeStream } from "./DecodedInstruction.js";
import { encodeAbc, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

/** A first-trip bridge can make a sound numeric loop look disconnected
 * from its FORNPREP. Delete only inert copies of original parameters to
 * scratch proved dead on every successor of the bridge. */
export function removeDeadNumericPrepMoves(p: Prototype): Prototype {
  const ops = p.instructions;
  if (p.locals.length || p.feedback.length || !p.numParams || ops.length > 384 || p.maxStackSize > 64 ||
      !ops.some(i => i.opcode === Opcode.FORNPREP) || !ops.some(i => i.opcode === Opcode.MOVE) ||
      ops.some(i => i.call || isFastCall(i.opcode) || i.capture || i.opcode === Opcode.CLOSEUPVALS ||
        i.opcode === Opcode.NATIVECALL || i.opcode === Opcode.BREAK || i.opcode === Opcode.FINCONSTRUCT ||
        i.opcode === Opcode.GETVARARGS || i.opcode === Opcode.SETLIST && i.c === 0 ||
        i.opcode === Opcode.RETURN && i.b === 0)) return p;
  const cfg = buildControlFlowGraph(p);
  const loops = findNaturalLoops(cfg, computeDominators(cfg));
  if (!loops.length) return p;
  let live: ReturnType<typeof computeLiveness> | undefined;
  const changed = new Set<number>();
  const written = new Set(cfg.blocks.filter(b => !b.unreachable).flatMap(b =>
    b.instructions.flatMap(i => i.defs)));
  for (const head of cfg.blocks) {
    const prep = head.instructions.at(-1);
    if (head.unreachable || prep?.opcode !== Opcode.FORNPREP || head.fallthrough === undefined ||
        head.branch === undefined || head.branch === head.fallthrough) continue;
    const bridge = cfg.blocks[head.fallthrough]!;
    if (bridge.unreachable || bridge.predecessors.filter(id=>!cfg.blocks[id]!.unreachable).length !== 1 ||
        bridge.successors.length !== 1 || !bridge.predecessors.includes(head.id)) continue;
    const header = followPureJumps(cfg, bridge.successors[0]!);
    const loop = loops.find(l => l.kind === "numeric-for" && l.header === header && !l.blocks.includes(bridge.id) &&
      l.backEdges.length === 1);
    if (!loop) continue;
    const latch = cfg.blocks[loop.latch]!;
    if (latch.instructions.at(-1)?.opcode !== Opcode.FORNLOOP || latch.instructions.at(-1)?.a !== prep.a ||
        latch.fallthrough === undefined || followPureJumps(cfg, latch.fallthrough) !== followPureJumps(cfg, head.branch)) continue;
    const moves = bridge.instructions.filter(i => i.opcode === Opcode.MOVE);
    if (!moves.length || moves.length > 4 || bridge.instructions.some((i,n) =>
      i.opcode !== Opcode.MOVE && i.opcode !== Opcode.NOP &&
      !(n === bridge.instructions.length-1 && (i.opcode === Opcode.JUMP || i.opcode === Opcode.JUMPX)))) continue;
    const liveOut = (live ??= computeLiveness(cfg)).liveOut[bridge.id]!;
    // Debug locals, open slots and captured/reference cells are excluded
    // above. Numeric loop setup registers must survive even when their
    // meaning is implicit in the step instruction.
    if (!moves.every(i => i.b < p.numParams && !written.has(i.b) && i.a >= p.numParams &&
      !(i.a >= prep.a && i.a <= prep.a + 2) && !liveOut.has(i.a))) continue;
    for (const i of moves) changed.add(i.pc);
  }
  if (!changed.size) return p;
  const code = p.code.slice();
  for (const pc of changed) code[pc] = encodeAbc(Opcode.NOP,0,0,0);
  const origins = new Map(ops.map(i=>[i.pc,i.originalPc ?? i.pc]));
  const instructions = decodeCodeStream(code,p.constants.length).map(i=>({...i,originalPc:origins.get(i.pc)}));
  return {...p,code,instructions};
}
