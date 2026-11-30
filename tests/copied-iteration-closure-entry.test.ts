import { expect, it } from "vitest";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, CaptureType, decode, Opcode, proto } from "./helpers.ts";

it.each(["same", "different slot", "reference", "interruptible adapter"] as const)(
  "links only identical fresh iteration-value closure packets (%s)",
  variant => {
    const {module} = decode(proto({maxStackSize:7, children:[
      proto({numParams:1, numUpvalues:1, instructions:[
        abc(Opcode.GETUPVAL, 1, 0, 0), abc(Opcode.MUL, 0, 0, 1), abc(Opcode.RETURN, 0, 2, 0),
      ]}),
    ], instructions:[
      abc(Opcode.NEWTABLE, 0, 0, 0), 0,
      ad(Opcode.LOADN, 1, 3), ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 3, 1),
      ad(Opcode.FORNPREP, 1, 8),    // 5 -> 14
      ad(Opcode.NEWCLOSURE, 4, 0), abc(Opcode.CAPTURE, CaptureType.VAL, 3, 0),
      abc(Opcode.SETTABLE, 4, 0, 3),
      ad(Opcode.FORNLOOP, 1, 1),    // 9 -> 11
      ad(Opcode.JUMP, 0, 3),
      ad(Opcode.NEWCLOSURE, 4, 0),
      abc(Opcode.CAPTURE, variant === "reference" ? CaptureType.REF : CaptureType.VAL, variant === "different slot" ? 1 : 3, 0),
      ad(variant === "interruptible adapter" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -6),
      abc(Opcode.RETURN, 0, 2, 0),
    ]}));
    const normalized = normalizeControlFlow(module).prototypes[module.mainProtoId]!;
    const all = buildControlFlowGraph(normalized).blocks.filter(b => !b.unreachable).flatMap(b => b.instructions);
    expect(all.filter(i => i.opcode === Opcode.NEWCLOSURE)).toHaveLength(variant === "same" ? 1 : 2);
    expect(all.some(i => i.opcode === Opcode.JUMPBACK)).toBe(variant === "interruptible adapter");
  },
);
