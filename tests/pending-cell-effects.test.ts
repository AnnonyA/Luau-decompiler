import {readFileSync} from "node:fs";
import {expect, it} from "vitest";
import {decompile} from "../src/decompile.js";

it("evaluates a field before a primitive write to its observed captured cell", () => {
  const bytes = readFileSync(new URL("./fixtures/pending-cell-effects/O0g1.luauc", import.meta.url));
  const result = decompile(bytes, {opcodeEncoding: "official"});
  if (!result.ok) throw new Error(result.error);
  expect(result.validation).toEqual([]);
  expect(result.source).toMatch(/local (\w+) = [^\n]*(?:bump)[^\n]*\n\w+ = 7[\s\S]*?name = \1/);
});
