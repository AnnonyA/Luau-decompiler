import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import type { Expression } from "../src/ast/Ast.ts";
import { decompile } from "../src/decompile.ts";

it.each(["O0g1", "O0g1+x5"])("keeps own fields and the full open tail across the diamond (%s)", profile => {
  const bytes = readFileSync(new URL(`./fixtures/open-list-diamond/${profile}.luauc`, import.meta.url));
  const result = decompile(bytes);
  if (!result.ok) throw Error(result.error);
  type Table = Extract<Expression, { kind: "table" }>;
  const tables = (node: unknown): Table[] => {
    if (!node || typeof node !== "object") return [];
    if (Array.isArray(node)) return node.flatMap(tables);
    return [...((node as {kind?: string}).kind === "table" ? [node as Table] : []), ...Object.values(node).flatMap(tables)];
  };
  const table = tables(result.ast).find(candidate => candidate.fields.some(field => field.name === "mark" || (field.key?.kind === "literal" && field.key.value === "mark")));
  expect(table?.fields).toHaveLength(3);
  expect(table?.fields[0]?.value).toMatchObject({ kind: "literal", value: "kept" });
  expect(table?.fields.at(-1)?.key).toBeUndefined();
  expect(table?.fields.at(-1)?.value.kind).toBe("call");
});
