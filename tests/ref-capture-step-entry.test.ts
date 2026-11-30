import { expect, it } from "vitest";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, CaptureType, decode, Opcode, proto } from "./helpers.ts";

it.each(["same", "different capture", "different delta", "closes outer", "poll"] as const)(
  "shares a peeled REF body only with identical effects and its exact iteration close (%s)", variant => {
    const head = (second: boolean) => [
      ad(Opcode.LOADK, 6, 0), abc(Opcode.MUL, 5, 4, 6), ad(Opcode.NEWCLOSURE, 6, 0),
      abc(Opcode.CAPTURE, CaptureType.REF, 0, 0),
      abc(Opcode.CAPTURE, CaptureType.REF, second && variant === "different capture" ? 4 : 5, 0),
      abc(Opcode.SETTABLE, 6, 1, 4), ad(Opcode.LOADK, 6, second && variant === "different delta" ? 0 : 1),
      abc(Opcode.SUB, 0, 0, 6),
    ];
    const child = proto({ maxStackSize: 2, numUpvalues: 2, instructions: [
      abc(Opcode.GETUPVAL, 0, 0, 0), abc(Opcode.GETUPVAL, 1, 1, 0), abc(Opcode.RETURN, 0, 3, 0),
    ] });
    const { module } = decode(proto({ maxStackSize: 7, numParams: 2, children: [child],
      constants: [{kind:"number", value:10}, {kind:"number", value:1}],
      instructions: [
        ad(Opcode.LOADN, 2, 3), ad(Opcode.LOADN, 3, 1), ad(Opcode.LOADN, 4, 1), ad(Opcode.FORNPREP, 2, 20),
        ...head(false), abc(Opcode.CLOSEUPVALS, variant === "closes outer" ? 0 : 5, 0, 0),
        ad(Opcode.FORNLOOP, 2, 1), ad(Opcode.JUMP, 0, 9),
        ...head(true), ad(variant === "poll" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -12),
        abc(Opcode.CLOSEUPVALS, 0, 0, 0), abc(Opcode.RETURN, 1, 2, 0),
      ],
    }));
    const normalized = normalizeControlFlow(module).prototypes[module.mainProtoId]!;
    const live = buildControlFlowGraph(normalized).blocks.filter(b => !b.unreachable).flatMap(b => b.instructions);
    expect(live.filter(i => i.opcode === Opcode.NEWCLOSURE)).toHaveLength(variant === "same" ? 1 : 2);
    expect(live.some(i => i.opcode === Opcode.JUMPBACK)).toBe(variant === "poll");
  },
);
