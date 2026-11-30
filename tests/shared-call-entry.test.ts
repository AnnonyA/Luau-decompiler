import { expect, it } from "vitest";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";

it.each(["same", "different argument", "interruptible adapter", "open call"] as const)(
  "shares a peeled argument prefix only if it enters the identical fixed call (%s)", variant => {
    const original = decode(proto({
      numParams: 3, maxStackSize: 8,
      instructions: [
        ad(Opcode.JUMPIF, 0, 3),       // 0 -> 4 or 1
        abc(Opcode.MOVE, 3, 1),        // 1, peeled alternate
        abc(Opcode.MOVE, 4, variant === "different argument" ? 0 : 2),
        ad(variant === "interruptible adapter" ? Opcode.JUMPBACK : Opcode.JUMP, 0, 2), // 3 -> 6
        abc(Opcode.MOVE, 3, 1),        // 4, loop entry
        abc(Opcode.MOVE, 4, 2),
        abc(Opcode.CALL, 3, 2, variant === "open call" ? 0 : 2), // 6, shared call
        ad(Opcode.JUMPIF, 3, 1),       // 7 -> 9 or 8
        ad(Opcode.JUMPBACK, 0, -5),   // 8 -> 4
        abc(Opcode.RETURN, 3, 2, 0),
      ],
    })).module;
    const candidate = normalizeControlFlow(original).prototypes[0]!;
    const cfg = buildControlFlowGraph(candidate);
    const live = cfg.blocks.filter(b => !b.unreachable).flatMap(b => b.instructions);
    expect(live.filter(i => i.opcode === Opcode.MOVE && i.a === 3))
      .toHaveLength(variant === "same" ? 1 : 2);
    expect(live.filter(i => i.opcode === Opcode.CALL)).toHaveLength(1);
    expect(live.filter(i => i.opcode === Opcode.JUMPBACK))
      .toHaveLength(variant === "interruptible adapter" ? 2 : 1);
  },
);
