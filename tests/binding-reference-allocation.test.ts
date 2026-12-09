import { expect, it } from "vitest";
import { analyzeBindings } from "../src/analysis/Bindings.js";
import { block, ident, lit } from "../src/ast/Ast.js";

it("keeps reference lists independent for shadowed names, captures and unused bindings", () => {
  const outerRead = ident("x"), outerWrite = ident("x"), innerRead = ident("x");
  const { bindings } = analyzeBindings(block([
    { kind:"local", names:["x","unused"], values:[lit(0),lit(1)] },
    { kind:"do", body:block([
      { kind:"local", names:["x"], values:[lit(2)] },
      { kind:"expression-stmt", expression:{ kind:"call", callee:ident("print"), args:[innerRead], open:false } },
    ]) },
    { kind:"return", values:[{ kind:"function-expr", params:[], isVararg:false, body:block([
      { kind:"assign", targets:[outerWrite], values:[lit(3)] },
      { kind:"return", values:[outerRead] },
    ]) }] },
  ]));
  const [outer, unused, inner] = bindings;
  expect(outer?.reads.map(r => r.node)).toEqual([outerRead]);
  expect(outer?.writes.map(r => r.node)).toEqual([outerWrite]);
  expect(outer?.captured).toBe(true);
  expect(inner?.reads.map(r => r.node)).toEqual([innerRead]);
  expect(inner?.writes).toEqual([]);
  expect(inner?.captured).toBe(false);
  expect(unused?.reads).toEqual([]);
  expect(unused?.writes).toEqual([]);
  expect(Object.isFrozen(unused!.reads)).toBe(true);
});
