import { expect, it } from "vitest";
import { abc, ad, Opcode, proto, sourceOf } from "./helpers.ts";

function loop(negative: boolean) {
  return proto({
    maxStackSize: 3, numParams: 1,
    constants: [{kind: "number", value: 1}],
    instructions: [
      ad(Opcode.LOADN, 1, 0),
      abc(Opcode.MOVE, 2, 1),
      ad(Opcode.JUMPIFNOT, 2, 5),
      abc(Opcode.ADDK, 1, 2, 0),
      abc(Opcode.LOADB, 2, 0),
      ad(Opcode.JUMPIFNOTLT, 1, -4), 0,
      ad(Opcode.JUMP, 0, negative ? 0 : -7),
      abc(Opcode.RETURN, 1, 2),
    ],
  });
}

it("keeps the move that supplies the next while test even if its adapter also has an outside entry", () => {
  const source = sourceOf(loop(false));
  const carried = /while (\w+) do\s+(\w+) = \1 \+ 1\s+\1 = false\s+if [^\n]+ then\s+\1 = \2/.exec(source);
  expect(carried).not.toBeNull();
});

it("does not turn a real exit into a next test update", () => {
  const source = sourceOf(loop(true));
  expect(source).not.toMatch(/while (\w+) do\s+(\w+) = \1 \+ 1\s+\1 = false\s+if [^\n]+ then\s+\1 = \2/);
});
