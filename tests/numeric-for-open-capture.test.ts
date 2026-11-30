import {readFileSync} from "node:fs";
import {expect, it} from "vitest";
import {decompile} from "../src/decompile.js";

it("retains the outer cell through a numeric loop's first REF capture and exit phi", () => {
  const input = readFileSync(new URL("./fixtures/numeric-for-open-capture/O0g1.luauc", import.meta.url));
  const result = decompile(input, {opcodeEncoding: "official"});
  if (!result.ok) throw new Error(result.error);
  expect(result.validation).toEqual([]);
  expect(result.source).toMatch(/local (\w+)(?:: string)? = "before"[\s\S]*?for \w+ = 3, 4 do\n\s+\1 = [^\n]*:lower\(\)[\s\S]*?print\(\1, /);
});
