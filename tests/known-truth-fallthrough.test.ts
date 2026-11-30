import { expect, it } from "vitest";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { findNaturalLoops } from "../src/cfg/NaturalLoops.ts";
import { computeDominators } from "../src/cfg/Dominators.ts";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";

it.each(["nil", "unknown", "interruptible adapter"] as const)(
  "separates a proven physical fallthrough from the loop latch (%s)", variant => {
    const original = decode(proto({numParams:4, maxStackSize:8, instructions:[
      abc(variant === "unknown" ? Opcode.MOVE : Opcode.LOADNIL, 4, 2, 0),
      ad(Opcode.JUMPIF, 0, 8), ad(Opcode.JUMPIF, 1, 7),  // early explicit entries
      ad(Opcode.JUMPIFNOT, 2, 5),                       // 3 -> early test at 9 or body at 4
      abc(Opcode.MOVE, 5, 3, 0),
      abc(Opcode.CALL, 5, 1, 2),
      abc(Opcode.MOVE, 4, 5, 0),
      ad(Opcode.JUMPBACK, 0, 2),                        // unknown repeated entry at 10
      abc(Opcode.NOP, 0, 0, 0),
      ad(Opcode.JUMPIF, 0, -6),                         // 9 -> 4 or physical latch at 10
      ad(Opcode.JUMPIF, 4, 1),                          // inverted test: skip the loop on truth
      ad(variant === "interruptible adapter" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -8),
      abc(Opcode.RETURN, 4, 2, 0),
    ]})).module;
    const candidate = normalizeControlFlow(original).prototypes[0]!;
    const testLocations = candidate.instructions.filter(i => (i.originalPc ?? i.pc) === 10);
    expect(testLocations.some(i => i.opcode === Opcode.JUMPIF && i.a === 4)).toBe(true);
    expect(testLocations.some(i => i.opcode === Opcode.JUMP)).toBe(variant === "nil");
    const cfg = buildControlFlowGraph(candidate);
    const loops = findNaturalLoops(cfg, computeDominators(cfg));
    if (variant === "nil") expect(loops.some(loop => loop.blocks.length > 1)).toBe(true);
    if (variant === "interruptible adapter") expect(candidate.instructions.some(i =>
      i.opcode === Opcode.JUMPBACK && (i.originalPc ?? i.pc) === 11)).toBe(true);
  },
);
