import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { block, chunk, ident, type Expression, type LocalDeclaration, type Statement } from "../src/ast/Ast.js";
import { recoverAdjacentLocalInitializers } from "../src/ast/AdjacentLocalInitializers.js";
import { printLuau } from "../src/print/LuauPrinter.js";

const declare = (...names: string[]): LocalDeclaration => ({ kind: "local", names, values: [] });
const assign = (names: string[], ...values: Expression[]): Statement => ({
  kind: "assign", targets: names.map(ident), values,
});
const call = (name: string): Expression => ({ kind: "call", callee: ident(name), args: [], open: false });

it("restores an adjacent declaration without changing the RHS list or its arity", () => {
  const declaration = declare("left", "middle", "right");
  const values = [call("leftValue"), call("tailValues")];
  const original = chunk([declaration, assign(declaration.names, ...values)]);
  const recovered = recoverAdjacentLocalInitializers(original);
  expect(recovered.body.statements).toEqual([{ ...declaration, values }]);
  if (!process.env.LUVEX_NATIVE_LUAU) return;
  const prefix = `
local calls = {}
local function leftValue()
    table.insert(calls, "left")
    return 10, 99
end
local function tailValues()
    table.insert(calls, "tail")
    return nil, 30, 40
end
`;
  const suffix = "\nprint(select('#', left, middle, right), left, middle, right, table.concat(calls, ','))\n";
  const dir = mkdtempSync(join(tmpdir(), "luvex-adjacent-"));
  try {
    for (const ast of [original, recovered]) {
      const path = join(dir, "test.luau");
      writeFileSync(path, prefix + printLuau(ast) + suffix);
      for (const profile of ["-O0", "-O1", "-O2"]) {
        expect(execFileSync(process.env.LUVEX_NATIVE_LUAU, [profile, path], { encoding: "utf8", timeout: 5000 }).trim())
          .toBe("3\t10\tnil\t30\tleft,tail");
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("does not rebind a read to an outer local in the initializer", () => {
  const previous = { ...declare("value"), values: [ident("outside")] };
  const ast = chunk([previous, declare("value"), assign(["value"], ident("value"))]);
  expect(recoverAdjacentLocalInitializers(ast)).toBe(ast);
});

it("does not change recursive captures or a literal's inferred debug name", () => {
  const fn: Expression = { kind: "function-expr", params: [], isVararg: false,
    body: block([{ kind: "return", values: [ident("make")] }]) };
  const ast = chunk([declare("make"), assign(["make"], fn)]);
  expect(recoverAdjacentLocalInitializers(ast)).toBe(ast);
});

it("keeps distinct, partial, reordered and explicitly scoped stores", () => {
  const cases = [
    [declare("left", "right"), assign(["right", "left"], call("read"))],
    [declare("left", "right"), assign(["left"], call("read"))],
    [declare("left"), assign(["global"], call("read"))],
    [{ ...declare("left"), debugDeclaration: { prototypeId: 0, startPc: 4, endPc: 8, register: 1 } }, assign(["left"], call("read"))],
  ];
  for (const statements of cases) {
    const ast = chunk(statements);
    expect(recoverAdjacentLocalInitializers(ast)).toBe(ast);
  }
});

it("retains a separate write for a captured cell and a forward constructor", () => {
  const reader: Expression = {
    kind: "function-expr", params: [], isVararg: false,
    body: block([{ kind: "return", values: [ident("cell")] }]),
  };
  const captured = chunk([declare("cell"), assign(["cell"], call("read")),
    { kind: "return", values: [reader] }]);
  expect(recoverAdjacentLocalInitializers(captured)).toBe(captured);
  const ctor = chunk([declare("cell"), assign(["cell"], { kind: "table", fields: [] })]);
  expect(recoverAdjacentLocalInitializers(ctor)).toBe(ctor);
});
