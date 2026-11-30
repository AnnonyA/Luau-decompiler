import { expect, it } from "vitest";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";

it.each(["same", "different callee", "fixed result", "interruptible"] as const)(
  "shares identical open producers without scalarizing or guessing their values (%s)", variant => {
    const {module} = decode(proto({numParams:4, maxStackSize:10, instructions:[
      abc(Opcode.MOVE, 4, 3, 0),
      ad(Opcode.JUMPIF, 0, 4),            // 1 -> 6
      ad(Opcode.LOADN, 5, 10),
      abc(Opcode.MOVE, 6, 1, 0),
      abc(Opcode.CALL, 6, 1, 0),
      ad(variant === "interruptible" ? Opcode.JUMPBACK : Opcode.JUMP, 0, 3),
      ad(Opcode.LOADN, 5, 20),
      abc(Opcode.MOVE, 6, variant === "different callee" ? 2 : 1, 0),
      abc(Opcode.CALL, 6, 1, variant === "fixed result" ? 4 : 0),
      abc(Opcode.CALL, 4, 0, 2),
      abc(Opcode.RETURN, 4, 2, 0),
    ]}));
    const candidate = normalizeControlFlow(module).prototypes[module.mainProtoId]!;
    const live = buildControlFlowGraph(candidate).blocks.filter(b => !b.unreachable).flatMap(b => b.instructions);
    expect(live.filter(i => i.opcode === Opcode.CALL && i.a === 6)).toHaveLength(variant === "same" ? 1 : 2);
    expect(live.filter(i => i.opcode === Opcode.CALL && i.b === 0 && i.a === 4)).toHaveLength(1);
    expect(live.some(i => i.opcode === Opcode.JUMPBACK)).toBe(variant === "interruptible");
  },
);
