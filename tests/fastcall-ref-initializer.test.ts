import { expect, it } from "vitest";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { BuiltinFunction } from "../src/decode/Opcode.ts";
import { abc, ad, CaptureType, decode, importConst, Opcode, proto, strings } from "./helpers.ts";

it.each(["same", "different index constant", "different reader cell", "different initializer", "poll"] as const)(
  "matches the entire fixed FASTCALL2K and fresh REF initializer (%s)", variant => {
    const opening = (second: boolean) => {
      const constant = second && variant === "different index constant" ? 4 : 2;
      return [
        abc(Opcode.FASTCALL2K, BuiltinFunction.TABLE_INSERT, 0, 5), constant,
        abc(Opcode.MOVE, 6, 0, 0), ad(Opcode.LOADK, 7, constant), ad(Opcode.GETIMPORT, 5, 3), 0x80000400,
        abc(Opcode.CALL, 5, 3, 1), abc(Opcode.NOP, 0, 0, 0),
        ad(Opcode.LOADN, 5, second && variant === "different initializer" ? 20 : 10), ad(Opcode.NEWCLOSURE, 6, 0),
        abc(Opcode.CAPTURE, CaptureType.REF, second && variant === "different reader cell" ? 4 : 5, 0),
      ];
    };
    const reader = proto({ maxStackSize: 1, numUpvalues: 1, instructions: [
      abc(Opcode.GETUPVAL, 0, 0, 0), abc(Opcode.RETURN, 0, 2, 0),
    ] });
    const { module } = decode(proto({ maxStackSize: 8, numParams: 2, children: [reader],
      constants: [...strings("table", "insert", "push"), importConst(["table", "insert"]), ...strings("other")],
      instructions: [
        ad(Opcode.LOADN, 2, 3), ad(Opcode.LOADN, 3, 1), ad(Opcode.LOADN, 4, 1), ad(Opcode.FORNPREP, 2, 28),
        ...opening(false), abc(Opcode.ADD, 5, 5, 4), abc(Opcode.SETTABLE, 6, 1, 4), abc(Opcode.CLOSEUPVALS, 5, 0, 0),
        ad(Opcode.FORNLOOP, 2, 1), ad(Opcode.JUMP, 0, 12), ...opening(true),
        ad(variant === "poll" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -17), abc(Opcode.RETURN, 0, 1, 0),
      ],
    }));
    const normalized = normalizeControlFlow(module).prototypes[module.mainProtoId]!;
    const live = buildControlFlowGraph(normalized).blocks.filter(b => !b.unreachable).flatMap(b => b.instructions);
    expect(live.filter(i => i.opcode === Opcode.FASTCALL2K)).toHaveLength(variant === "same" ? 1 : 2);
    expect(live.some(i => i.opcode === Opcode.JUMPBACK)).toBe(variant === "poll");
  },
);
