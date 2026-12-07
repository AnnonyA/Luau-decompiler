import { expect, it } from "vitest";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { findNaturalLoops } from "../src/cfg/NaturalLoops.ts";
import { computeDominators } from "../src/cfg/Dominators.ts";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, CaptureType, decode, Opcode, proto } from "./helpers.ts";

it.each(["private nil", "unknown", "captured nil"] as const)(
  "threads only a proven incoming truth edge of a private slot (%s)",
  variant => {
    const original = decode(proto({
      numParams: 2, maxStackSize: 8,
      children: [proto({numUpvalues: 1, instructions: [abc(Opcode.GETUPVAL, 0, 0, 0), abc(Opcode.RETURN, 0, 2, 0)]})],
      instructions: [
        abc(variant === "unknown" ? Opcode.MOVE : Opcode.LOADNIL, 2, 0, 0),
        ...(variant === "captured nil"
          ? [ad(Opcode.NEWCLOSURE, 5, 0), abc(Opcode.CAPTURE, CaptureType.REF, 2, 0)]
          : [abc(Opcode.NOP, 0, 0, 0), abc(Opcode.NOP, 0, 0, 0)]),
        ad(Opcode.JUMPIF, 0, 4),                 // 3: two entrances to the latch
        ad(Opcode.JUMPIFNOT, 0, 3),              // 4
        abc(Opcode.MOVE, 3, 1),                  // 5: loop body
        abc(Opcode.CALL, 3, 1, 2),               // 6: next condition is unknown
        abc(Opcode.MOVE, 2, 3),                  // 7
        ad(Opcode.JUMPIFNOT, 2, -4),             // 8 -> 5
        abc(Opcode.RETURN, 2, 2, 0),             // 9
      ],
    })).module;
    const candidate = normalizeControlFlow(original).prototypes[original.mainProtoId]!;
    const from = candidate.instructions.filter(i => (i.originalPc ?? i.pc) === 3 || (i.originalPc ?? i.pc) === 4);
    expect(from).toHaveLength(2);
    for (const jump of from) {
      const target = candidate.instructions.find(i => i.pc === jump.jumpTarget)!;
      expect(target.originalPc ?? target.pc).toBe(variant === "private nil" ? 5 : 8);
    }
    const cfg = buildControlFlowGraph(candidate);
    const loops = findNaturalLoops(cfg, computeDominators(cfg));
    if (variant === "private nil") expect(loops.some(l => l.kind === "repeat")).toBe(true);
  },
);

it.each([["AND", 5], ["OR", 8]] as const)(
  "does not confuse a known nil lhs with a missing rhs fact (%s)",
  (op, expectedTarget) => {
    const original = decode(proto({
      numParams: 2, maxStackSize: 8,
      instructions: [
        abc(Opcode.LOADNIL, 2, 0, 0),
        abc(Opcode[op], 2, 2, 0),                // B is nil; C is an unknown parameter.
        abc(Opcode.NOP, 0, 0, 0),
        ad(Opcode.JUMPIF, 0, 4),
        ad(Opcode.JUMPIFNOT, 0, 3),
        abc(Opcode.MOVE, 3, 1),
        abc(Opcode.CALL, 3, 1, 2),
        abc(Opcode.MOVE, 2, 3),
        ad(Opcode.JUMPIFNOT, 2, -4),
        abc(Opcode.RETURN, 2, 2, 0),
      ],
    })).module;
    const result = normalizeControlFlow(original).prototypes[original.mainProtoId]!;
    for (const pc of [3, 4]) {
      const jump = result.instructions.find(i => (i.originalPc ?? i.pc) === pc)!;
      const target = result.instructions.find(i => i.pc === jump.jumpTarget)!;
      expect(target.originalPc ?? target.pc).toBe(expectedTarget);
    }
  },
);
