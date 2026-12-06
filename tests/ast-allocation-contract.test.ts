import { expect,it } from "vitest";
import { cloneAst } from "../src/ast/AstClone.js";
import { chunk,lit } from "../src/ast/Ast.js";
import { replaceReferences } from "../src/analysis/Bindings.js";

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
