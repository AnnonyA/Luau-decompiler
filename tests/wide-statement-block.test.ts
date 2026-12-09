import { describe, expect, it } from "vitest";
import { abc, ad, decode, Opcode, proto, ret, strings } from "./helpers.ts";

import { reconstructFunction } from "../src/reconstruct/Reconstructor.ts";

describe("wide statement blocks", () => {
  it.each([3, 138_822])("keeps %i writes without spreading them as arguments", (count) => {
    const instructions = [ad(Opcode.LOADN, 0, 7), ad(Opcode.LOADN, 1, 11)];
    for (let i = 0; i < count; i++) instructions.push(abc(Opcode.SETGLOBAL, i % 2), 0);
    instructions.push(ret());
    const {module} = decode(proto({instructions, constants: strings("sink")}));
    const fn = reconstructFunction(module, module.prototypes[0]!);
    const writes = fn.body.statements.filter(statement =>
      statement.kind === "assign" && statement.targets[0]?.kind === "identifier" &&
      statement.targets[0].name === "sink",
    );
    expect(writes).toHaveLength(count);
    expect(writes.every(statement => statement.kind === "assign" && statement.values.length === 1)).toBe(true);
  }, 60_000);
});
