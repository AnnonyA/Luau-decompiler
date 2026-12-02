import {expect,it} from "vitest";
import {block,ident,lit,type Chunk,type Statement} from "../src/ast/Ast.ts";
import {printLuau} from "../src/print/LuauPrinter.ts";
import {restoreDebugShadowNames} from "../src/reconstruct/DebugShadowNames.ts";

const local = (name:string, debugName?:string):Statement => ({kind:"local",names:[name], values:[lit(1)],
  definition:debugName ? {prototypeId:0,pc:0,register:0,debugName} : undefined});
const sink = (...names:string[]):Statement => ({kind:"expression-stmt",
  expression:{kind:"call",callee:ident("sink"),args:names.map(ident),open:false}});
const make = (body:Statement[]):Chunk => ({kind:"chunk",body:block(body)});

it("restores source spellings in disjoint branches including references",()=>{
  const ast = make([{kind:"if",test:ident("flag"),branches:[],
    consequent:block([local("part"),sink("part")]),
    alternate:block([local("part2","part"),sink("part2")]),
  }]);
  const source = printLuau(restoreDebugShadowNames(ast));
  expect(source.match(/local part = 1/g)).toHaveLength(2);
  expect(source).not.toMatch(/part2/);
});

it("rejects a rename that captures an outer cell still read by a closure",()=>{
  const ast = make([local("part"),local("part2","part"),{
    kind:"return",values:[{kind:"function-expr",params:[],isVararg:false,
      body:block([{kind:"return",values:[ident("part"),ident("part2")]}])}]
  }]);
  const source = printLuau(restoreDebugShadowNames(ast));
  expect(source).toContain("local part2 = 1");
  expect(source).toContain("return part, part2");
});

it("rejects a rename that turns a global reference into a local read",()=>{
  const ast = make([local("part2","part"),sink("part","part2")]);
  expect(printLuau(restoreDebugShadowNames(ast))).toContain("sink(part, part2)");
});
