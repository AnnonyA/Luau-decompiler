import { expect, it } from "vitest";
import { encodeE } from "../src/decode/Opcode.ts";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto, sourceOf } from "./helpers.ts";

type Variant = "open" | "close-in-between" | "fixed" | "different-base" | "interrupting" | "fixed-prefix";

function fixture(variant: Variant) {
  const barrier = variant === "close-in-between" ? [abc(Opcode.CLOSEUPVALS, 4, 0, 0)] : [];
  return proto({
    maxStackSize: 6, numParams: 3,
    instructions: [
      ad(Opcode.JUMPIFNOT, 0, 3 + barrier.length),
      abc(Opcode.MOVE, 3, 1, 0), abc(Opcode.CALL, 3, 1, 0),
      ...barrier, variant === "interrupting" ? encodeE(Opcode.JUMPX, 2) : ad(Opcode.JUMP, 0, 2),
      abc(Opcode.MOVE, 3, 2, 0), abc(Opcode.CALL, 3, 1, 0),
      abc(Opcode.RETURN, variant === "different-base" ? 4 : variant === "fixed-prefix" ? 2 : 3, variant === "fixed" ? 2 : 0, 0),
    ],
  });
}

it.each(["open", "fixed-prefix"] as const)("keeps both branch-produced open packs at a terminal return (%s)", variant => {
  const input = fixture(variant);
  const original = decode(input).module;
  const normalized = normalizeControlFlow(original).prototypes[0]!;
  expect(original.prototypes[0]!.instructions.filter(insn => insn.opcode === Opcode.RETURN)).toHaveLength(1);
  expect(normalized.instructions.filter(insn => insn.opcode === Opcode.RETURN && insn.b === 0)).toHaveLength(2);
  expect(normalized.instructions.filter(insn => insn.opcode === Opcode.CALL && insn.c === 0)).toHaveLength(2);
  const output = sourceOf(input);
  expect(variant === "open" ? output.match(/return \w+\(\)/g) :
    output.match(/return \w+, \w+\(\)/g)).toHaveLength(2);
});

it.each(["close-in-between", "fixed", "different-base", "interrupting"] as const)(
  "does not duplicate a non-transparent or mismatched terminal return (%s)",
  variant => {
    const original = decode(fixture(variant)).module;
    const normalized = normalizeControlFlow(original).prototypes[0]!;
    expect(normalized.instructions.filter(insn => insn.opcode === Opcode.RETURN)).toHaveLength(1);
  },
);
