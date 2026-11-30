import { expect, it } from "vitest";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { BuiltinFunction } from "../src/decode/Opcode.ts";
import { abc, ad, decode, importConst, Opcode, proto, strings } from "./helpers.ts";

it.each(["same", "different selector", "different constant", "fixed fallback", "poll"] as const)(
  "shares only the same FASTCALL1 and open vararg fallback (%s)", variant => {
    const packet = (second: boolean) => [
      ad(Opcode.LOADK, 5, second && variant === "different constant" ? 3 : 0),
      abc(Opcode.FASTCALL1, second && variant === "different selector" ? BuiltinFunction.TYPE :
        BuiltinFunction.SELECT_VARARG, 5, 3),
      ad(Opcode.GETIMPORT, 4, 2), 0x40100000,
      abc(Opcode.GETVARARGS, 6, 0, 0), abc(Opcode.CALL, 4, second && variant === "fixed fallback" ? 2 : 0, 2),
    ];
    const { module } = decode(proto({ maxStackSize: 12, isVararg: true,
      constants: [...strings("#", "select"), importConst(["select"]), {kind:"number", value:2}],
      instructions: [
        abc(Opcode.PREPVARARGS, 0, 0, 0), ad(Opcode.LOADN, 0, 0), ad(Opcode.LOADN, 1, 3), ad(Opcode.LOADN, 2, 1),
        ad(Opcode.LOADN, 3, 1), ad(Opcode.FORNPREP, 1, 17), ...packet(false), abc(Opcode.NOP, 0, 0, 0),
        abc(Opcode.ADD, 0, 0, 4), ad(Opcode.FORNLOOP, 1, 1), ad(Opcode.JUMP, 0, 7), ...packet(true),
        ad(variant === "poll" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -10),
        abc(Opcode.LOADNIL, 1, 0, 0), abc(Opcode.RETURN, 0, 3, 0),
      ],
    }));
    const normalized = normalizeControlFlow(module).prototypes[module.mainProtoId]!;
    const live = buildControlFlowGraph(normalized).blocks.filter(b => !b.unreachable).flatMap(b => b.instructions);
    expect(live.filter(i => i.opcode === Opcode.FASTCALL1)).toHaveLength(variant === "same" ? 1 : 2);
    expect(live.some(i => i.opcode === Opcode.JUMPBACK)).toBe(variant === "poll");
  },
);
