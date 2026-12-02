import {expect,it} from "vitest";
import {block,chunk,ident,lit,type Expression} from "../src/ast/Ast.js";
import {recoverFunctionEvidence} from "../src/reconstruct/FunctionEvidence.js";
import {printLuau} from "../src/print/LuauPrinter.js";
const call=(name:string):Expression=>({kind:"call",callee:ident(name),args:[],open:false});

it("omits only visibly literal scalar return types in useful mode",()=>{
  const ast=chunk([
    {kind:"function-decl",local:true,name:"status",params:[],isVararg:false,
      body:block([{kind:"return",values:[lit("ready")]}])},
    {kind:"local",names:["word"],values:[call("status")]},
    {kind:"return",values:[ident("word")]},
  ]);
  expect(printLuau(recoverFunctionEvidence(ast))).toContain("local function status()\n");
  expect(printLuau(recoverFunctionEvidence(ast,{typeAnnotations:"functions"}))).toContain("local function status(): string\n");
  const explicit=chunk([{...ast.body.statements[0]!,returnType:"string"} as typeof ast.body.statements[number],
    ...ast.body.statements.slice(1)]);
  expect(printLuau(recoverFunctionEvidence(explicit))).toContain("local function status(): string\n");
});

it("keeps an obvious nil-bearing result pack annotation in useful mode",()=>{
  const ast=chunk([
    {kind:"function-decl",local:true,name:"values",params:[],isVararg:false,
      body:block([{kind:"return",values:[lit(null),lit(7),lit(null)]}])},
    {kind:"local",names:["a","b","c"],values:[call("values")]},
    {kind:"return",values:[ident("a"),ident("b"),ident("c")]},
  ]);
  const source=printLuau(recoverFunctionEvidence(ast));
  expect(source).toContain("local function values(): (nil, number, nil)\n");
  expect(source).toContain("return nil, 7, nil");
  expect(printLuau(recoverFunctionEvidence(ast,{typeAnnotations:"functions"}))).toContain(
    "local function values(): (nil, number, nil)\n");
});
