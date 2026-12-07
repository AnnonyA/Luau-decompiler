import { expect, it } from "vitest";
import { block, ident, lit, type Chunk } from "../src/ast/Ast.js";
import { printLuau } from "../src/print/LuauPrinter.js";
import { inferHumanNames } from "../src/reconstruct/NameInference.js";

it("still folds an unnamed receiver not matching the generated-name pattern", () => {
  const ast: Chunk = { kind: "chunk", body: block([
    { kind: "local", names: ["pending"], values: [
      { kind: "call", callee: ident("fetch"), args: [], open: false },
    ] },
    { kind: "local", names: ["answer"], values: [
      { kind: "method-call", object: ident("pending"), name: "read", args: [], open: false },
    ] },
    { kind: "return", values: [ident("answer"), lit(true)] },
  ]) };
  const result = printLuau(inferHumanNames(ast), { indent: 4 });
  expect(result).toContain("fetch():read()");
  expect(result).not.toContain("local pending");
});

it("still removes an overwritten initializer when no adjacent callee or return fold is possible", () => {
  const ast: Chunk = { kind: "chunk", body: block([
    { kind: "local", names: ["tmp10"], values: [lit(18)] },
    { kind: "assign", targets: [ident("tmp10")], values: [lit(20)] },
    { kind: "return", values: [ident("tmp10"), lit(true)] },
  ]) };
  const result = printLuau(inferHumanNames(ast), { indent: 4 });
  expect(result).not.toMatch(/\b18\b/);
  const local = result.match(/local (\w+) = 20\b/)?.[1];
  expect(local).toBeDefined();
  expect(result).toContain(`return ${local}, true`);
});
