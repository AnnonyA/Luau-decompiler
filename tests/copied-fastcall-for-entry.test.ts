import { expect, it } from "vitest";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";

it.each(["same", "different selector", "different fallback", "different arity", "interruptible adapter"] as const)(
  "links numeric preparation and step only across the same FASTCALL packet (%s)", variant => {
    const original = decode(proto({numParams:2, maxStackSize:10, instructions:[
      abc(Opcode.NEWTABLE, 2, 0, 0), 0,
      ad(Opcode.LOADN, 3, 70), ad(Opcode.LOADN, 4, 1), ad(Opcode.LOADN, 5, 65),
      ad(Opcode.FORNPREP, 3, 12),                // 5 -> 18
      abc(Opcode.FASTCALL1, 42, 5, 2),           // 6 -> 10
      abc(Opcode.MOVE, 7, 5, 0), abc(Opcode.MOVE, 6, 1, 0),
      abc(Opcode.CALL, 6, 2, 2),                 // 9 fallback
      abc(Opcode.SETTABLE, 6, 2, 5),             // 10 shared tail
      ad(Opcode.FORNLOOP, 3, 1),                 // 11 -> 13 or 12
      ad(Opcode.JUMP, 0, 5),                     // 12 -> 18
      abc(Opcode.FASTCALL1, variant === "different selector" ? 41 : 42, 5, 2),
      abc(Opcode.MOVE, 7, 5, 0),
      abc(Opcode.MOVE, 6, variant === "different fallback" ? 0 : 1, 0),
      abc(Opcode.CALL, 6, 2, variant === "different arity" ? 3 : 2),
      ad(variant === "interruptible adapter" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -8),
      abc(Opcode.RETURN, 2, 2, 0),
    ]})).module;
    const observed = normalizeControlFlow(original).prototypes[0]!;
    const blocks = buildControlFlowGraph(observed).blocks.filter(b => !b.unreachable);
    const ops = blocks.flatMap(b => b.instructions);
    expect(ops.filter(i => i.opcode === Opcode.FASTCALL1)).toHaveLength(variant === "same" ? 1 : 2);
    expect(ops.filter(i => i.opcode === Opcode.FORNLOOP)).toHaveLength(1);
    expect(ops.some(i => i.opcode === Opcode.JUMPBACK)).toBe(variant === "interruptible adapter");
  },
);
