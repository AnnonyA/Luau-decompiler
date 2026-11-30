import { expect, it } from "vitest";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";

it.each(["same", "different operand", "different target", "interruptible adapter"] as const)(
  "recovers the inner guard within one enclosing iterator activation (%s)", variant => {
    const original = decode(proto({
      numParams: 3, maxStackSize: 12,
      instructions: [
        ad(Opcode.LOADN, 3, 2), ad(Opcode.LOADN, 4, 1), ad(Opcode.LOADN, 5, 1),
        ad(Opcode.FORNPREP, 3, 14),            // 3 -> 18
        ad(Opcode.LOADN, 7, 10),              // 4, first guard
        ad(Opcode.JUMPIFLE, 7, 8), 0,         // 5 -> 14 or 7
        ad(Opcode.JUMPIF, 1, 6),              // 7 -> 14 or 8
        ad(Opcode.JUMP, 0, 8),                // 8 -> 17
        ad(Opcode.LOADN, 7, 10),              // 9, restart guard
        ad(Opcode.JUMPIFLE, 7, variant === "different target" ? 6 : 3),
        variant === "different operand" ? 2 : 0,  // 10 -> 14 or 12
        ad(variant === "interruptible adapter" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -6), // 12 -> 7
        abc(Opcode.NOP, 0, 0, 0),
        abc(Opcode.ADD, 0, 0, 2),             // 14
        ad(Opcode.JUMPIF, 1, -7),             // 15 -> 9 or 16
        ad(Opcode.JUMP, 0, 0),                // 16 -> 17
        ad(Opcode.FORNLOOP, 3, -14),          // 17 -> 4 or 18
        abc(Opcode.RETURN, 0, 2, 0),
      ],
    })).module;
    const candidate = normalizeControlFlow(original).prototypes[0]!;
    const instructions = buildControlFlowGraph(candidate).blocks.filter(block => !block.unreachable)
      .flatMap(block => block.instructions);
    expect(instructions.filter(op => op.opcode === Opcode.JUMPIFLE)).toHaveLength(variant === "same" ? 1 : 2);
    expect(instructions.some(op => op.opcode === Opcode.FORNLOOP)).toBe(true);
    expect(instructions.some(op => op.opcode === Opcode.JUMPBACK)).toBe(variant === "interruptible adapter");
  },
);
