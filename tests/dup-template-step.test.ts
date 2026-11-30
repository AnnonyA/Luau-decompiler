import { expect, it } from "vitest";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { encodeE } from "../src/decode/Opcode.ts";
import { abc, ad, CaptureType, decode, Opcode, proto } from "./helpers.ts";

it.each(["same", "different constant slot", "escaping template", "open destination cell", "poll"] as const)(
  "connects only the identical nonescaping template load (%s)", variant => {
    const child = proto({ maxStackSize: 1, instructions: [abc(Opcode.RETURN, 0, 1, 0)] });
    const refUser = proto({ maxStackSize: 1, numUpvalues: 1, instructions: [
      abc(Opcode.GETUPVAL, 0, 0, 0), abc(Opcode.RETURN, 0, 2, 0),
    ] });
    const { module } = decode(proto({ maxStackSize: 6, children: [child, refUser],
      constants: [{kind:"closure", protoId:0}, {kind:"closure", protoId:0}],
      instructions: [
        abc(Opcode.LOADNIL, 4, 0, 0),
        variant === "open destination cell" ? ad(Opcode.NEWCLOSURE, 5, 1) : abc(Opcode.NOP, 0, 0, 0),
        variant === "open destination cell" ? abc(Opcode.CAPTURE, CaptureType.REF, 4, 0) : abc(Opcode.NOP, 0, 0, 0),
        ad(Opcode.LOADN, 0, 3), ad(Opcode.LOADN, 1, 1), ad(Opcode.LOADN, 2, 1),
        ad(Opcode.FORNPREP, 0, 5), ad(Opcode.DUPCLOSURE, 4, 0),
        ad(Opcode.FORNLOOP, 0, 1), encodeE(Opcode.JUMPX, 2),
        ad(Opcode.DUPCLOSURE, 4, variant === "different constant slot" ? 1 : 0),
        ad(variant === "poll" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -4),
        variant === "escaping template" ? abc(Opcode.RETURN, 4, 2, 0) : ad(Opcode.LOADN, 4, 17),
        abc(Opcode.CLOSEUPVALS, 4, 0, 0), abc(Opcode.RETURN, 4, 2, 0),
      ],
    }));
    const normalized = normalizeControlFlow(module).prototypes[module.mainProtoId]!;
    const live = buildControlFlowGraph(normalized).blocks.filter(b => !b.unreachable).flatMap(b => b.instructions);
    expect(live.filter(i => i.opcode === Opcode.DUPCLOSURE)).toHaveLength(variant === "same" ? 1 : 2);
    expect(live.some(i => i.opcode === Opcode.JUMPX)).toBe(true);
    expect(live.some(i => i.opcode === Opcode.JUMPBACK)).toBe(variant === "poll");
  },
);
