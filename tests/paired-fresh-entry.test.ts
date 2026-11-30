import { expect, it } from "vitest";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, CaptureType, decode, Opcode, proto } from "./helpers.ts";

it.each(["same", "different capture", "ref capture", "poll"] as const)(
  "shares a fresh closure producer only when its capture is identical (%s)", variant => {
    const thunk = proto({ maxStackSize: 1, numUpvalues: 1, instructions: [
      abc(Opcode.GETUPVAL, 0, 0, 0), abc(Opcode.RETURN, 0, 2, 0),
    ] });
    const { module } = decode(proto({ maxStackSize: 6, numParams: 1, children: [thunk],
      instructions: [
        ad(Opcode.LOADN, 1, 3), ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 3, 1), ad(Opcode.FORNPREP, 1, 9),
        ad(Opcode.NEWCLOSURE, 4, 0), abc(Opcode.CAPTURE, CaptureType.VAL, 0, 0),
        ad(Opcode.NEWCLOSURE, 5, 0), abc(Opcode.CAPTURE, CaptureType.VAL, 4, 0),
        ad(Opcode.FORNLOOP, 1, 1), ad(Opcode.JUMP, 0, 3),
        ad(Opcode.NEWCLOSURE, 4, 0), abc(Opcode.CAPTURE,
          variant === "ref capture" ? CaptureType.REF : CaptureType.VAL, variant === "different capture" ? 3 : 0, 0),
        ad(variant === "poll" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -7), abc(Opcode.RETURN, 4, 3, 0),
      ],
    }));
    const normalized = normalizeControlFlow(module).prototypes[module.mainProtoId]!;
    const live = buildControlFlowGraph(normalized).blocks.filter(b => !b.unreachable).flatMap(b => b.instructions);
    expect(live.filter(i => i.opcode === Opcode.NEWCLOSURE)).toHaveLength(variant === "same" ? 2 : 3);
    if (variant === "different capture") expect(live.some(i => i.capture?.source === 3)).toBe(true);
    if (variant === "ref capture") expect(live.some(i => i.capture?.type === CaptureType.REF)).toBe(true);
    expect(live.some(i => i.opcode === Opcode.JUMPBACK)).toBe(variant === "poll");
  },
);
