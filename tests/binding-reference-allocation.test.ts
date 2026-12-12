import { expect, it } from "vitest";
import { analyzeBindings, usedRootLocals } from "../src/analysis/Bindings.js";
import { block, ident, lit, type Statement } from "../src/ast/Ast.js";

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

it("matches full binding analysis for root presence across writes, shadows, and captures", () => {
  const local = (name: string): Statement => ({kind:"local",names:[name],values:[]});
  const shadowed = local("x"), written = local("y"), captured = local("z"), repeatOnly = local("r");
  const root = block([
    shadowed, written, captured, repeatOnly,
    {kind:"do",body:block([
      local("x"),
      {kind:"return",values:[ident("x")]},
    ])},
    {kind:"assign",targets:[ident("y")],values:[lit(4)]},
    {kind:"repeat",body:block([local("r")]),test:ident("r")},
    {kind:"return",values:[{kind:"function-expr",params:[],isVararg:false,body:block([
      {kind:"return",values:[ident("z")]},
    ])}]},
  ]);
  const candidates = new Set([shadowed,written,captured,repeatOnly]);
  const expected = new Set(analyzeBindings(root).bindings.filter(b =>
    b.scope === root && candidates.has(b.declaration as Statement) && (b.reads.length || b.writes.length)
  ).map(b => b.declaration));
  expect(usedRootLocals(root,candidates)).toEqual(expected);
  expect(expected).toEqual(new Set([written,captured]));
});

it("matches the last binding when a statement identity is encountered more than once", () => {
  const local: Statement = {kind:"local",names:["x"],values:[]};
  const root = block([
    local,
    {kind:"expression-stmt",expression:ident("x")},
    {kind:"do",body:block([local])},
  ]);
  expect(usedRootLocals(root,new Set([local]))).toEqual(new Set());
});
