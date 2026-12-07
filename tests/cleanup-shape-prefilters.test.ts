import { expect, it } from "vitest";
import { block, chunk, ident, lit } from "../src/ast/Ast.js";
import { cleanupAst } from "../src/ast/AstCleanup.js";
import { printLuau } from "../src/print/LuauPrinter.js";

const options = {
  typeAnnotations: "off" as const, ifExpressions: false, earlyReturn: false,
  interpolatedStrings: false, mathConstants: false, foldSingleUseTemps: false,
};

it("removes a dead nil declaration while retaining the lexical cell of a subsequent write", () => {
  const input = chunk([
    { kind: "local", names: ["unused"], values: [lit(null)] },
    { kind: "local", names: ["written"], values: [lit(null)] },
    { kind: "assign", targets: [ident("written")], values: [
      { kind: "call", callee: ident("supply"), args: [], open: false },
    ] },
    { kind: "return", values: [lit(true)] },
  ]);
  const code = printLuau(cleanupAst(input, options));
  expect(code).not.toContain("unused");
  expect(code).toContain("local written = nil");
  expect(code).toContain("written = supply()");
});

it("finds a nested registration for a callback declared in the containing block", () => {
  const input = chunk([
    { kind: "function-decl", local: true, name: "handleJoin", params: ["value"], isVararg: false,
      body: block([{ kind: "return", values: [ident("value")] }]) },
    { kind: "if", test: ident("enabled"), consequent: block([
      { kind: "expression-stmt", expression: { kind: "method-call",
        object: { kind: "property", object: ident("players"), name: "PlayerAdded" },
        name: "Connect", args: [ident("handleJoin")], open: false } },
    ]), branches: [] },
  ]);
  const code = printLuau(cleanupAst(input, options));
  expect(code).toContain("function handleJoin(player)");
  expect(code).toContain("PlayerAdded:Connect(handleJoin)");
});
