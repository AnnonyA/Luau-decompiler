import {readFileSync} from "node:fs";
import {expect, it} from "vitest";
import {decompile} from "../src/decompile.ts";

it("emits a shared fallback once and keeps each observable lookup in its original predicate", () => {
  const bytes = readFileSync(new URL("./fixtures/compound-branch-guards/observations-O1g2.luauc", import.meta.url));
  const result = decompile(bytes);
  if (!result.ok) throw new Error(result.error);
  expect(result.validation).toEqual([]);
  expect(result.source).toMatch(/if flag and (\w+)\.first and \1\.second then/);
  expect(result.source).toMatch(/elseif flag and (\w+)\.first and \1\.last then/);
  expect(result.source.match(/\.fallback\b/g)).toHaveLength(1);
});
