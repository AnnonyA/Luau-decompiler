import { expect, it } from "vitest";
import { analyzeBindings } from "../src/analysis/Bindings.ts";
import { block, chunk, ident, lit, type Expression, type Statement } from "../src/ast/Ast.ts";
import { cleanupAst } from "../src/ast/AstCleanup.ts";
import { defaultCleanupOptions } from "../src/decompile.ts";

const returned = (value: Expression): Statement => ({ kind: "return", values: [value] });
const fn = (name: string, params: string[], value: Expression): Statement =>
  ({ kind: "function-decl", local: true, name, params, isVararg: false, body: block([returned(value)]) });

it("renames a generic closure by binding, not a same-spelled parameter", () => {
  // Intentionally reuse the placeholder object across two lexical scopes.
  const placeholder = ident("function_");
  const input = chunk([
    fn("function_", [], lit("outer")),
    { kind: "expression-stmt", expression: { kind: "call", callee: ident("consume"), args: [placeholder] } },
    fn("shadow", ["function_"], placeholder),
    fn("capture", [], placeholder),
    // A fresh rename to callback would be captured by this unused parameter.
    fn("avoid", ["callback"], placeholder),
    returned(ident("shadow")),
  ]);
  const actual = cleanupAst(input, defaultCleanupOptions({ foldSingleUseTemps: false, ifExpressions: false }));
  const { bindings } = analyzeBindings(actual.body);
  const handler = bindings.find(binding => binding.scope === actual.body &&
    binding.declaration.kind === "function-decl" && binding.name.startsWith("callback"));
  const shadow = bindings.find(binding => binding.declaration.kind === "function-decl" &&
    binding.declaration.name === "shadow" && binding.declarationIndex === 0);
  expect(handler?.reads).toHaveLength(3);
  expect(shadow?.reads).toHaveLength(1);
  expect(placeholder.name).toBe("function_");
});
