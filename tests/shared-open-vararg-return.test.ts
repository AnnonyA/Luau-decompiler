import { expect, it } from "vitest";
import { encodeE } from "../src/decode/Opcode.ts";
import { abc, ad, CaptureType, Opcode, proto, sourceOf } from "./helpers.ts";

type Variant = "same" | "fixed" | "other-base" | "ref-captured";
function input(variant: Variant) {
  const ref = variant === "ref-captured";
  const child = proto({ numUpvalues: 1, maxStackSize: 1,
    instructions: [abc(Opcode.GETUPVAL, 0, 0, 0), abc(Opcode.RETURN, 0, 2, 0)] });
  const initialization = ref
    ? [ad(Opcode.NEWCLOSURE, 2, 0), abc(Opcode.CAPTURE, CaptureType.REF, 3, 0)]
    : [];
  return proto({ numParams: 2, isVararg: true, maxStackSize: 6, children: ref ? [child] : [],
    instructions: [
      abc(Opcode.PREPVARARGS, 2, 0, 0), ...initialization,
      ad(Opcode.JUMPIF, 0, 4), // -> right producer
      abc(Opcode.MOVE, 5, 1, 0), abc(Opcode.CALL, 5, 1, 1),
      abc(Opcode.GETVARARGS, variant === "other-base" ? 4 : 3, variant === "fixed" ? 3 : 0, 0),
      encodeE(Opcode.JUMPX, 1), // -> return after the right producer
      abc(Opcode.GETVARARGS, 3, 0, 0), abc(Opcode.RETURN, 3, 0, 0),
    ] });
}

it("joins identical open reads of function varargs, keeping earlier branch effects", () => {
  const text = sourceOf(input("same"));
  expect(text).toMatch(/if [^\n]+ then\n\s+\w+\(\)\nend/);
  expect(text).toMatch(/\breturn \.\.\./);
  expect(text).not.toMatch(/[=] \.\.\./);
});

it.each(["fixed", "other-base", "ref-captured"] as const)(
  "does not use the identical-pack proof when a predecessor is %s",
  variant => expect(sourceOf(input(variant))).not.toMatch(/^return \.\.\.$/m),
);
