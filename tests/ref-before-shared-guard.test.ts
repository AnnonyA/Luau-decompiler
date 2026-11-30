import { expect, it } from "vitest";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, CaptureType, decode, Opcode, proto } from "./helpers.ts";

it.each(["same", "different delta", "different ref slot", "different destination", "poll"] as const)(
  "shares REF creation and mutation only before the same physical guard (%s)", variant => {
    const head = (second: boolean) => [
      ad(Opcode.NEWCLOSURE, 5, 0),
      abc(Opcode.CAPTURE, CaptureType.REF, second && variant === "different ref slot" ? 1 : 0, 0),
      abc(Opcode.SUBK, 0, 0, second && variant === "different delta" ? 1 : 0),
      ad(Opcode.LOADK, 6, 1),
    ];
    const child = proto({ maxStackSize: 1, numUpvalues: 1, instructions: [
      abc(Opcode.GETUPVAL, 0, 0, 0), abc(Opcode.RETURN, 0, 2, 0),
    ] });
    const { module } = decode(proto({ maxStackSize: 7, numParams: 2, children: [child],
      constants: [{kind:"number", value:2}, {kind:"number", value:4}], instructions: [
        ad(Opcode.LOADN, 2, 3), ad(Opcode.LOADN, 3, 1), ad(Opcode.LOADN, 4, 1), ad(Opcode.FORNPREP, 2, 16),
        ...head(false), ad(Opcode.JUMPIFLT, 6, 2), 0, ad(Opcode.JUMP, 0, 9), abc(Opcode.SETTABLE, 5, 1, 4),
        ad(Opcode.FORNLOOP, 2, 1), ad(Opcode.JUMP, 0, 6), ...head(true),
        ad(variant === "poll" ? Opcode.JUMPBACK : Opcode.JUMP,
          0, variant === "different destination" ? -8 : -11),
        abc(Opcode.NOP, 0, 0, 0), abc(Opcode.CLOSEUPVALS, 0, 0, 0), abc(Opcode.RETURN, 1, 2, 0),
      ],
    }));
    const normalized = normalizeControlFlow(module).prototypes[module.mainProtoId]!;
    const live = buildControlFlowGraph(normalized).blocks.filter(b => !b.unreachable).flatMap(b => b.instructions);
    expect(live.filter(i => i.opcode === Opcode.NEWCLOSURE)).toHaveLength(variant === "same" ? 1 : 2);
    expect(live.some(i => i.opcode === Opcode.JUMPBACK)).toBe(variant === "poll");
  },
);
