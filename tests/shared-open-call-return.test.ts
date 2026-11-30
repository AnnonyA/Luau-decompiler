import { expect, it } from "vitest";
import { encodeE } from "../src/decode/Opcode.ts";
import { abc, ad, Opcode, proto, sourceOf } from "./helpers.ts";

function input(variant: "paired" | "fixed" | "intervening-write") {
  const after = variant === "intervening-write" ? [ad(Opcode.LOADN, 5, 33)] : [];
  return proto({
    numParams: 4, maxStackSize: 8,
    instructions: [
      ad(Opcode.JUMPIF, 0, 3 + after.length),
      abc(Opcode.MOVE, 4, 1, 0),
      abc(Opcode.CALL, 4, 1, variant === "fixed" ? 2 : 0), ...after,
      encodeE(Opcode.JUMPX, 3),
      abc(Opcode.MOVE, 4, 3, 0), abc(Opcode.MOVE, 5, 2, 0),
      abc(Opcode.CALL, 5, 1, 0), abc(Opcode.RETURN, 4, 0, 0),
    ],
  });
}

it("keeps both open CALL returns, including a fixed prefix in only one arm", () => {
  const source = sourceOf(input("paired"));
  expect(source).toMatch(/return \w+\(\)/);
  expect(source).toMatch(/return \w+, \w+\(\)/);
});

it.each(["fixed", "intervening-write"] as const)(
  "does not use the all-tail proof when one predecessor is %s",
  variant => expect(sourceOf(input(variant))).not.toMatch(/return \w+, \w+\(\)/),
);

it("preserves the path-specific arity when a branch returns a CALL and the other returns prefixed varargs", () => {
  const source = sourceOf(proto({
    numParams: 3, maxStackSize: 8, isVararg: true,
    instructions: [
      abc(Opcode.PREPVARARGS, 3), ad(Opcode.JUMPIF, 0, 3),
      abc(Opcode.MOVE, 4, 1, 0), abc(Opcode.CALL, 4, 1, 0),
      encodeE(Opcode.JUMPX, 2),
      abc(Opcode.MOVE, 4, 2, 0), abc(Opcode.GETVARARGS, 5, 0, 0),
      abc(Opcode.RETURN, 4, 0, 0),
    ],
  }));
  expect(source).toMatch(/return \w+\(\)/);
  expect(source).toMatch(/return \w+, \.\.\./);
});
