import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { block, chunk, ident, lit, type Expression, type FunctionDeclaration, type Statement } from "../src/ast/Ast.ts";
import { recoverIndexedUpdates } from "../src/ast/IndexedUpdates.ts";
import { decompile } from "../src/decompile.ts";
import { printLuau } from "../src/print/LuauPrinter.ts";

const index = (table: Expression, key: Expression): Expression => ({ kind: "index", table, key });
const assign = (target: Expression, left: Expression): Statement => ({
  kind: "assign", targets: [target], values: [{ kind: "binary", op: "^", left, right: lit(2) }],
});
const fn = (statements: Statement[], params = ["items", "key"]): FunctionDeclaration => ({
  kind: "function-decl", local: true, name: "update", params, isVararg: false, body: block(statements),
});
const text = (statement: Statement) => printLuau(recoverIndexedUpdates(chunk([statement])));
const direct = (name = "items", key = "key") => assign(index(ident(name), ident(key)), index(ident(name), ident(key)));

it("recovers the same stable binding, not merely the same spelling", () => {
  expect(text(fn([direct()]))).toContain("items[key] ^= 2");
  expect(text(fn([direct("globalItems")]))).toContain("globalItems[key] = globalItems[key] ^ 2");
  expect(text(fn([direct("items", "globalKey")]))).not.toContain("^=");
});

it.each(["items", "key"])("leaves a mutable captured %s to the original evaluation", name => {
  const update = fn([{ ...fn([{ kind: "assign", targets: [ident(name)], values: [lit(1)] }], []),
    name: "mutate" }, direct()]);
  expect(text(update)).not.toContain("^=");
});

it("does not recover repeated calls or chained field reads as stable bases", () => {
  const base: Expression = { kind: "call", callee: ident("getItems"), args: [], open: false };
  const property: Expression = { kind: "property", object: ident("items"), name: "nested" };
  for (const operand of [base, property]) {
    const s = assign(index(operand, lit(1)), index(operand, lit(1)));
    expect(text(fn([s]))).not.toContain("^=");
  }
});

it("does not match different scalar keys or absorb across intervening effects", () => {
  expect(text(fn([assign(index(ident("items"), lit(1)), index(ident("items"), lit(2)))]))).not.toContain("^=");
  const value: Expression = { kind: "property", object: ident("items"), name: "nested" };
  const observe: Expression = { kind: "call", callee: ident("observe"), args: [], open: false };
  const source = text(fn([{ kind: "local", names: ["scratch"], values: [value],
    definition: { prototypeId: 0, pc: 1, register: 2 } },
    { kind: "expression-stmt", expression: observe }, direct("scratch")]));
  expect(source).toContain("local scratch = items.nested");
  expect(source).not.toContain("items.nested[key] ^=");
});

it("keeps a user local even when only the two indexed operands refer to it", () => {
  const value: Expression = { kind: "property", object: ident("items"), name: "nested" };
  const source = text(fn([{ kind: "local", names: ["named"], values: [value],
    definition: { prototypeId: 0, pc: 1, register: 2, debugName: "named" } }, direct("named")]));
  expect(source).toContain("local named = items.nested");
  expect(source).toContain("named[key] ^= 2");
});

it("restores indexed compound syntax in official bytecode while preserving the disabled option", () => {
  const bytes = readFileSync(new URL("fixtures/indexed-updates/observations.O0g2.luac", import.meta.url));
  expect(createHash("sha256").update(bytes).digest("hex")).toBe("7bf5be56728af0c30109dd71588268d7530e5cdcd4704d9c589f9eb5f26e5bf1");
  const result = decompile(bytes, { opcodeEncoding: "official" });
  if (!result.ok) throw new Error(result.error);
  expect(result.validation).toEqual([]);
  expect(result.source).toMatch(/\.items\[[^\]]+\] \^=/);
  expect(result.source).toMatch(/\.items\[[^\]]+\] \/\/=/);
  const expanded = decompile(bytes, { opcodeEncoding: "official", foldSingleUseTemps: false });
  if (!expanded.ok) throw new Error(expanded.error);
  expect(expanded.source).not.toMatch(/\] (?:\/\/|\^)=/);
});
