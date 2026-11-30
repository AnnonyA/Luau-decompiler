import { expect, it } from "vitest";
import { decodeBytecode } from "../src/decode/Decoder.ts";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, CaptureType, compile, Opcode, proto, sourceOf } from "./helpers.ts";

type Variant = "exact" | "different-slot" | "different-mode" | "copied-close" | "wrong-close";

function fixture(variant: Variant) {
  const child = proto({
    maxStackSize: 4, numUpvalues: 2, numParams: 1,
    instructions: [
      abc(Opcode.GETUPVAL, 1, 0, 0),
      abc(Opcode.ADD, 1, 1, 0), abc(Opcode.SETUPVAL, 1, 0, 0),
      abc(Opcode.GETUPVAL, 2, 1, 0),
      abc(Opcode.ADD, 2, 2, 0), abc(Opcode.SETUPVAL, 2, 1, 0),
      abc(Opcode.MOVE, 3, 1, 0),
      abc(Opcode.RETURN, 2, 3, 0),
    ],
  });
  const body = (copy: boolean) => [
    abc(Opcode.MOVE, 5, 2, 0), ad(Opcode.NEWCLOSURE, 6, 0),
    abc(Opcode.CAPTURE, CaptureType.REF, 4, 0),
    abc(Opcode.CAPTURE, copy && variant === "different-mode" ? CaptureType.VAL : CaptureType.REF,
      copy && variant === "different-slot" ? 4 : 5, 0),
    abc(Opcode.SETTABLE, 6, 3, 2),
  ];
  const secondClose = variant === "copied-close" ? [abc(Opcode.CLOSEUPVALS, 5, 0, 0)] : [];
  return proto({
    maxStackSize: 7, children: [child],
    instructions: [
      ad(Opcode.LOADN, 0, 3), ad(Opcode.LOADN, 1, 1), ad(Opcode.LOADN, 2, 1),
      abc(Opcode.NEWTABLE, 3, 0, 0), 0, ad(Opcode.LOADN, 4, 0),
      ad(Opcode.FORNPREP, 0, 14 + secondClose.length),
      ...body(false),
      abc(Opcode.CLOSEUPVALS, variant === "wrong-close" ? 6 : 5, 0, 0),
      ad(Opcode.FORNLOOP, 0, 1),
      ad(Opcode.JUMP, 0, 6 + secondClose.length),
      ...body(true), ...secondClose,
      ad(Opcode.JUMP, 0, -9),
      abc(Opcode.CLOSEUPVALS, 4, 0, 0), abc(Opcode.RETURN, 3, 2, 0),
    ],
  });
}

function normalizedOf(variant: Variant) {
  const input = decodeBytecode(compile(fixture(variant))).module;
  return normalizeControlFlow(input).prototypes[input.mainProtoId]!;
}

it("rejoins atomic fresh closure copies before the same per-iteration cell close", () => {
  const output = normalizedOf("exact");
  const step = output.instructions.find(insn => insn.opcode === Opcode.FORNLOOP)!;
  expect(output.instructions.find(insn => insn.pc === step.jumpTarget)?.originalPc).toBe(7);
  expect(output.instructions.filter(insn => insn.opcode === Opcode.NEWCLOSURE)).toHaveLength(1);
  expect(output.instructions.filter(insn => insn.opcode === Opcode.CLOSEUPVALS)).toHaveLength(2);
  expect(sourceOf(fixture("exact"))).toContain("for ");
});

it.each(["different-slot", "different-mode", "copied-close", "wrong-close"] as const)(
  "does not coalesce packets with a distinct %s",
  (variant) => {
    const output = normalizedOf(variant);
    const step = output.instructions.find(insn => insn.opcode === Opcode.FORNLOOP)!;
    const entry = output.instructions.find(insn => insn.pc === step.jumpTarget)!;
    expect(entry.originalPc ?? entry.pc).toBe(15);
    expect(output.instructions.filter(insn => insn.opcode === Opcode.NEWCLOSURE)).toHaveLength(2);
  },
);

