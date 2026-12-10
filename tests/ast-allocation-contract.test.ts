import { expect,it } from "vitest";
import { cloneAst } from "../src/ast/AstClone.js";
import { chunk,lit,type Expression } from "../src/ast/Ast.js";
import { replaceReferences } from "../src/analysis/Bindings.js";

import { forEachChildExpression, mapChildExpressions } from "../src/ast/AstWalk.js";
function ownProto(target: object, value: unknown): void {
  Object.defineProperty(target,"__proto__",{value,enumerable:true,writable:true,configurable:true});
}
it("copies shared AST nodes, sparse arrays, and own data keys exactly",()=>{
  const value=lit(-0);
  const values=[value,,value] as Array<typeof value>;
  const root=chunk([{kind:"return",values}]);
  ownProto(value,lit(Number.NaN));
  Object.defineProperty(value,"omitted",{value:1,enumerable:false});
  const result=cloneAst(root);
  const s=result.body.statements[0];
  if(s?.kind!=="return")throw Error("unexpected AST");
  const [x,,y]=s.values;
  expect(x).not.toBe(value);
  expect(x).toBe(y);
  expect(1 in s.values).toBe(false);
  expect(s.values).toHaveLength(3);
  expect(x?.kind==="literal"&&Object.is(x.value,-0)).toBe(true);
  expect(Object.getPrototypeOf(x)).toBe(Object.prototype);
  expect(Object.hasOwn(x!,"__proto__")).toBe(true);
  expect(Object.hasOwn(x!,"omitted")).toBe(false);
  expect(Number.isNaN((Object.getOwnPropertyDescriptor(x!,"__proto__")!.value).value)).toBe(true);
});

it("replaces only exact AST identities and retains own __proto__ data",()=>{
  const target={kind:"identifier",name:"counter"};
  const lookalike={...target};
  const replacement={kind:"identifier",name:"shadow"};
  const tree={values:[target,,lookalike,target]};
  ownProto(tree,lookalike);
  let replacements=0;
  const copy=replaceReferences(tree,new Map([[target,replacement]]),()=>{replacements++;});
  expect(replacements).toBe(2);
  expect(copy.values[0]).toBe(replacement);
  expect(copy.values[3]).toBe(replacement);
  expect(copy.values[2]).toEqual(lookalike);
  expect(copy.values[2]).not.toBe(lookalike);
  expect(1 in copy.values).toBe(false);
  expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
  expect(Object.getOwnPropertyDescriptor(copy,"__proto__")?.value).toEqual(lookalike);
});

it("visits the same direct expressions as the rewriter, in order, with original identities", () => {
  const a = lit(1), b = lit(2), c = lit(3), d = lit(4);
  const args = [b, , c, b] as Expression[];
  const samples: Expression[] = [
    {kind:"call", callee:a, args},
    {kind:"method-call", object:a, method:"m", args},
    {kind:"index", table:a, key:b},
    {kind:"table", fields:[{key:a, value:b}, {value:c}]},
    {kind:"if-expr", test:a, consequent:b, branches:[{test:c,value:d}], alternate:b},
    {kind:"interp", parts:[{kind:"expr",value:a},{kind:"expr",value:"raw"},{kind:"expr",value:b}]},
    a,
  ];
  for (const node of samples) {
    const expected: Expression[] = [], actual: Expression[] = [];
    expect(mapChildExpressions(node, child => { expected.push(child); return child; })).toBe(node);
    forEachChildExpression(node, child => { actual.push(child); });
    expect(actual).toHaveLength(expected.length);
    expected.forEach((child, index) => expect(actual[index]).toBe(child));
  }
});

it("rewrites a late table child once, preserving evaluation order, holes and provenance", () => {
  const a = lit(1), b = lit(2), c = lit(3), d = lit(4), updated = lit(5);
  const first = { key: a, value: b }, second = { list: true, value: c }, last = { name: "named", value: d };
  const input: Extract<Expression, { kind: "table" }> = {
    kind: "table",
    fields: [first, , second, last] as Array<typeof first | typeof second | typeof last>,
    nativeTableSite: { ownerProtoId: 1, pc: 19, register: 3 },
  };
  const visits: Expression[] = [];
  const unchanged = mapChildExpressions(input, e => { visits.push(e); return e; });
  expect(unchanged).toBe(input);
  expect(visits).toEqual([a, b, c, d]);
  visits.length = 0;
  const output = mapChildExpressions(input, e => { visits.push(e); return e === c ? updated : e; });
  expect(visits).toEqual([a, b, c, d]);
  if (output.kind !== "table") throw Error("expected table");
  expect(output).not.toBe(input);
  expect(output.nativeTableSite).toBe(input.nativeTableSite);
  expect(output.fields).toHaveLength(4);
  expect(1 in output.fields).toBe(false);
  expect(output.fields[0]).not.toBe(first);
  expect(output.fields[0]?.key).toBe(a);
  expect(output.fields[0]?.value).toBe(b);
  expect(output.fields[2]?.list).toBe(true);
  expect(output.fields[2]?.value).toBe(updated);
  expect(output.fields[3]).not.toBe(last);
  expect(output.fields[3]?.name).toBe("named");
  expect(output.fields[3]?.value).toBe(d);
  expect(input.fields[2]?.value).toBe(c);
});
