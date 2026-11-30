import { expect, it } from "vitest";
import { abc, ad, Opcode, proto, sourceOf } from "./helpers.ts";

it.each([false, true])("writes the outer PHI bindings with a single fixed tuple (mixed=%s)", mixed => {
  const move = (a: number, b: number) => abc(Opcode.MOVE, a, b);
  const child = proto({
    instructions: [
      abc(Opcode.PREPVARARGS, 1),
      ad(Opcode.JUMPIFNOT, 0, mixed ? 4 : 2),
      abc(Opcode.GETVARARGS, 1, 4),
      ...(mixed ? [move(5, 3), ad(Opcode.LOADN, 3, 19)] : []),
      ad(Opcode.JUMP, 0, 3),
      ad(Opcode.LOADN, 1, 11), ad(Opcode.LOADN, 2, 22), ad(Opcode.LOADN, 3, 33),
      move(4, 3), move(5, 2), move(6, 1), abc(Opcode.RETURN, 4, 4),
    ],
    maxStackSize: 7, numParams: 1, isVararg: true,
  });
  const source = sourceOf(proto({
    instructions: [ad(Opcode.NEWCLOSURE, 0, 0), abc(Opcode.RETURN, 0, 2)],
    children: [child],
  }));
  expect(source).toMatch(/^\s+\w+, \w+, \w+ = \.\.\.$/m);
  expect(source).not.toMatch(/^\s+local \w+, \w+, \w+ = \.\.\.$/m);
});
