import { expect, it } from "vitest";
import { abc, ad, Opcode, proto, sourceOf } from "./helpers.ts";

it("keeps every fixed list batch and the final open tail after a long scalar prefix", () => {
  const size = 640;
  const code: number[] = [abc(Opcode.PREPVARARGS, 0), abc(Opcode.NEWTABLE, 0), size];
  for (let i = 0; i < size; i += 40) {
    for (let j = 0; j < 40; j++) code.push(ad(Opcode.LOADN, j + 1, (i + j) % 97));
    code.push(abc(Opcode.SETLIST, 0, 1, 41), i + 1);
  }
  code.push(abc(Opcode.GETVARARGS, 1, 0), abc(Opcode.SETLIST, 0, 1, 0), size + 1,
    abc(Opcode.RETURN, 0, 2));
  const src = sourceOf(proto({ isVararg: true, maxStackSize: 41, instructions: code }));
  expect(src.replace(/\s+/g, " ")).toContain(
    Array.from({ length: size }, (_, i) => i % 97).join(", ") + ", ...",
  );
});
