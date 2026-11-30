import {readFileSync} from "node:fs";
import {expect, it} from "vitest";
import {decompile} from "../src/decompile.js";

const bytes = readFileSync(new URL("./fixtures/nested-table-field-order/O0g1.luauc", import.meta.url));

it("preserves a nested keyed store before the later scalar store", () => {
  const result = decompile(bytes, {opcodeEncoding: "official"});
  if (!result.ok) throw new Error(result.error);
  expect(result.validation).toEqual([]);
  expect(result.source).toContain('{ items = { "x", "y" }, hidden = true }');
});

it("does not move a nested keyed store before an earlier scalar store", () => {
  const result = decompile(bytes, {opcodeEncoding: "official"});
  if (!result.ok) throw new Error(result.error);
  expect(result.source).toContain('{ hidden = true, items = { "x", "y" } }');
});
