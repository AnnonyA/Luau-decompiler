import { buildControlFlowGraph } from "../cfg/ControlFlowGraph.js";
import { findCyclicComponents } from "../cfg/Cycles.js";
import { decodeCodeStream } from "./DecodedInstruction.js";
import { encodeAd, encodeE, isFastCall, Opcode } from "./Opcode.js";
import { lineAt, type Prototype } from "./Prototype.js";

const guardTests = new Set([Opcode.JUMPIF, Opcode.JUMPIFNOT, Opcode.JUMPIFEQ, Opcode.JUMPIFNOTEQ,
  Opcode.JUMPIFLT, Opcode.JUMPIFLE, Opcode.JUMPIFNOTLT, Opcode.JUMPIFNOTLE,
  Opcode.JUMPXEQKN, Opcode.JUMPXEQKB, Opcode.JUMPXEQKS, Opcode.JUMPXEQKNIL]);
const guardSetup = new Set([Opcode.LOADN, Opcode.LOADK, Opcode.LOADKX, Opcode.LOADB, Opcode.LOADNIL, Opcode.MOVE, Opcode.NOP]);
const jumps = new Set([Opcode.JUMP, Opcode.JUMPX, Opcode.JUMPBACK]);

function jump(op: Opcode, from: number, to: number): number | undefined {
  const offset = to - from - 1;
  if (op === Opcode.JUMPX) return offset >= -0x800000 && offset < 0x800000 ? encodeE(op, offset) : undefined;
  return offset >= -0x8000 && offset < 0x8000 ? encodeAd(op, 0, offset) : undefined;
}

/** An external edge can enter the body directly while another must first run
 * its latch test. Split off just the initial test on the checked edge, so the
 * body dominates the remaining cycle. Effects in the body are never copied. */
export function splitLoopEntryGuards(proto: Prototype): Prototype {
  const insns = proto.instructions;
  // Appending the guard must not expose it via an old fallthrough or end-of-code edge.
  if (proto.locals.length || proto.feedback.length || insns.at(-1)?.opcode !== Opcode.RETURN ||
      insns.some(i => i.jumpTarget === proto.code.length) ||
      !insns.some(i => i.jumpTarget !== undefined && i.jumpTarget <= i.pc)) return proto;
  const cfg = buildControlFlowGraph(proto);
  const protectedPcs = new Set<number>();
  for (const i of insns) {
    if (i.jumpTarget !== undefined && (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)) {
      for (let pc = i.pc; pc <= i.jumpTarget; pc++) protectedPcs.add(pc);
    }
  }
  let words: number[] | undefined;
  const origins: number[] = [];
  for (const component of findCyclicComponents(cfg)) {
    const inside = new Set(component);
    const entries = component.map(id => cfg.blocks[id]!).filter(b => b.id === cfg.entry ||
      b.predecessors.some(p => !cfg.blocks[p]!.unreachable && !inside.has(p)));
    if (entries.length !== 2) continue;
    for (const guard of entries) {
      const body = entries.find(b => b !== guard)!;
      const test = guard.instructions.at(-1)!;
      if (guard.id === cfg.entry || guard.fallthrough === undefined || guard.branch === undefined ||
          inside.has(guard.fallthrough) === inside.has(guard.branch) || !guardTests.has(test.opcode) ||
          guard.instructions.some(i => protectedPcs.has(i.pc)) ||
          !guard.instructions.slice(0, -1).every(i => guardSetup.has(i.opcode) && i.jumpTarget === undefined)) continue;
      const next = cfg.blocks[inside.has(guard.fallthrough) ? guard.fallthrough : guard.branch]!;
      // If entering the body executes an adapter, both copies of the test
      // must still execute its exact opcode. JUMPX and JUMPBACK poll the VM.
      const adapter = next === body ? undefined : next.instructions[0];
      if (adapter && (next.instructions.length !== 1 || !jumps.has(adapter.opcode) ||
          next.branch !== body.id || protectedPcs.has(adapter.pc))) continue;
      const sources = guard.predecessors.filter(id => !inside.has(id) && !cfg.blocks[id]!.unreachable)
        .map(id => cfg.blocks[id]!.instructions.at(-1)!);
      const start = words?.length ?? proto.code.length;
      if (!sources.length || sources.some(i => !jumps.has(i.opcode) || i.jumpTarget !== guard.startPc ||
          protectedPcs.has(i.pc) || jump(i.opcode, i.pc, start) === undefined)) continue;

      // Lay out the copy as [setup, test (+ AUX), fallthrough jump, taken jump].
      // The test jumps over exactly one word regardless of its instruction width.
      const fallPc = start + guard.endPc - guard.startPc;
      const routes = [guard.fallthrough, guard.branch].map((id, n) => {
        if (adapter && id === next.id) return { word: jump(adapter.opcode, fallPc + n, body.startPc), origin: adapter.pc };
        return { word: jump(Opcode.JUMP, fallPc + n, cfg.blocks[id]!.startPc), origin: test.pc };
      });
      if (routes.some(route => route.word === undefined)) continue;
      words ??= Array.from(proto.code);
      for (const i of sources) words[i.pc] = jump(i.opcode, i.pc, start)!;
      for (let pc = guard.startPc; pc < guard.endPc; pc++) {
        words.push(pc === test.pc ? encodeAd(test.opcode, test.a, test.width) : proto.code[pc]!);
        origins.push(pc);
      }
      for (const route of routes) {
        words.push(route.word!);
        origins.push(route.origin);
      }
      break;
    }
  }
  if (!words) return proto;
  const code = Uint32Array.from(words), instructions = decodeCodeStream(code, proto.constants.length);
  const sourcePc = (pc: number) => pc < proto.code.length ? pc : origins[pc - proto.code.length]!;
  const original = new Map(insns.map(i => [i.pc, i.originalPc ?? i.pc]));
  for (const i of instructions) i.originalPc = original.get(sourcePc(i.pc))!;
  const line = (pc: number) => lineAt(proto, sourcePc(pc)) ?? proto.lineDefined;
  return { ...proto, code, instructions, lineInfo: proto.lineInfo && {
    lineGapLog2: 0, deltas: new Uint8Array(code.length),
    absolute: Int32Array.from(code, (_, pc) => line(pc) - (pc ? line(pc - 1) : 0)),
  } };
}
