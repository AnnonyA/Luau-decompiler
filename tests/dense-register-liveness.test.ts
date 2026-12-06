import { expect, it } from "vitest";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto, sourceOf } from "./helpers.ts";

it("agrees across the dense liveness threshold at an open return crossing register 31", () => {
  const input = (padding: number) => proto({
    numParams: 1, isVararg: true, maxStackSize: 37,
    instructions: [
      abc(Opcode.PREPVARARGS, 1, 0, 0),
      ...Array<number>(padding).fill(abc(Opcode.NOP, 0, 0, 0)),
      ad(Opcode.LOADN, 30, 707),
      ad(Opcode.JUMPIFNOT, 0, 2),
      ad(Opcode.LOADN, 31, 17),
      ad(Opcode.JUMP, 0, 1),
      ad(Opcode.LOADN, 31, 23),
      abc(Opcode.GETVARARGS, 32, 0, 0),
      abc(Opcode.RETURN, 31, 0, 0),
    ],
  });
  const small = input(0), large = input(1100);
  for (const main of [small, large]) {
    const normalized = normalizeControlFlow(decode(main).module).prototypes[0]!;
    const numbers = normalized.instructions.filter(i => i.opcode === Opcode.LOADN);
    expect(numbers.map(i => i.a)).toEqual([31, 31]);
  }
  expect(sourceOf(large)).toBe(sourceOf(small));
});
