import { expect, it } from "vitest";
import { abc, ad, Opcode, proto, sourceOf } from "./helpers.ts";

// Either factory returns (iterator, state, initial control) into R3..5.
// FORGPREP is the first instruction shared by the two incoming edges.
it("assigns both factory calls to the iterator tuple read at the join", () => {
  const child = proto({ numParams: 3, maxStackSize: 8, instructions: [
    ad(Opcode.JUMPIFNOT, 0, 3),
    abc(Opcode.MOVE, 3, 1), abc(Opcode.CALL, 3, 1, 4), ad(Opcode.JUMP, 0, 2),
    abc(Opcode.MOVE, 3, 2), abc(Opcode.CALL, 3, 1, 4),
    ad(Opcode.FORGPREP, 3, 1), abc(Opcode.CALL, 7, 1, 1), ad(Opcode.FORGLOOP, 3, -2), 2,
    abc(Opcode.RETURN, 0, 1),
  ] });
  const source = sourceOf(proto({ maxStackSize: 1, children: [child], instructions: [
    ad(Opcode.NEWCLOSURE, 0, 0), abc(Opcode.RETURN, 0, 2),
  ] }));
  const inputs = /for [^\n]+? in (\w+, \w+, \w+) do/.exec(source)?.[1];
  expect(inputs).toBeDefined();
  const writes = source.split("\n").map(line => line.trim()).filter(line => line.startsWith(inputs + " = "));
  expect(writes).toHaveLength(2);
  expect(new Set(writes).size).toBe(2);
});
