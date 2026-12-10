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

it("restores duplicates and expired names only after the repeat test", () => {
  const init = ident("x"), test = ident("x"), after = ident("x"), expired = ident("onlyInside");
  const loopLimit = ident("x"), iteratorRead = ident("x");
  const root = block([
    { kind:"local", names:["x"], values:[lit(1)] },
    { kind:"repeat", body:block([
      { kind:"local", names:["x","x","onlyInside"], values:[init,lit(2),lit(3)] },
    ]), test },
    { kind:"numeric-for", name:"x", start:loopLimit, stop:lit(0), body:block([
      { kind:"expression-stmt", expression:iteratorRead },
    ]) },
    { kind:"return", values:[after,expired] },
  ]);
  const {bindings,globals} = analyzeBindings(root);
  expect(bindings.map(b=>[b.name,b.declarationIndex])).toEqual([
    ["x",0],["x",0],["x",1],["onlyInside",2],["x",undefined],
  ]);
  expect(bindings[0]!.reads.map(r=>r.node)).toEqual([init,loopLimit,after]);
  expect(bindings[1]!.reads).toEqual([]);
  expect(bindings[2]!.reads[0]?.node).toBe(test);
  expect(bindings[4]!.reads[0]?.node).toBe(iteratorRead);
  expect([...globals]).toEqual(["onlyInside"]);
});

it("forwards an outer capture through an intermediate closure after shadowed siblings", () => {
  const outerRead = ident("x"), siblingRead = ident("x"), after = ident("x");
  const grandchild = block([{kind:"return",values:[outerRead]}]);
  const parent = block([{kind:"return",values:[{
    kind:"function-expr",params:[],isVararg:false,body:grandchild,
  }]}]);
  const sibling = block([
    {kind:"local",names:["x"],values:[lit(2)]},
    {kind:"return",values:[siblingRead]},
  ]);
  const root = block([
    {kind:"local",names:["x"],values:[lit(1)]},
    {kind:"local",names:["sibling"],values:[{
      kind:"function-expr",params:[],isVararg:false,body:sibling,
    }]},
    {kind:"return",values:[{kind:"function-expr",params:[],isVararg:false,body:parent},after]},
  ]);
  const captures = new Map();
  const {bindings} = analyzeBindings(root,captures);
  expect(bindings.map(b=>b.name)).toEqual(["x","x","sibling"]);
  const [outer,inner] = bindings;
  expect(outer!.reads.map(r=>r.node)).toEqual([outerRead,after]);
  expect(outer!.captured).toBe(true);
  expect(inner!.reads[0]?.node).toBe(siblingRead);
  expect(inner!.captured).toBe(false);
  expect([...captures.get(grandchild)]).toEqual(["x"]);
  expect([...captures.get(parent)]).toEqual(["x"]);
  expect(captures.has(sibling)).toBe(false);
});
