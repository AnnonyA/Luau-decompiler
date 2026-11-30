import {readFileSync} from "node:fs";
import {expect, it} from "vitest";
import {decompile} from "../src/decompile.js";

it("samples a numbered field before its source register is reassigned", () => {
  const bytes = readFileSync(new URL("./fixtures/pending-numbered-store/O1g1.luauc", import.meta.url));
  const result = decompile(bytes, {opcodeEncoding: "official"});
  if (!result.ok) throw new Error(result.error);
  expect(result.validation).toEqual([]);
  expect(result.source).toMatch(/local (\w+) = (\w+)\n\2 \+= 1[\s\S]*?\[2\] = \1/);
});
