import {expect,it} from "vitest";
import {block,chunk,ident,type Expression,type Statement} from "../src/ast/Ast.ts";
import {printLuau} from "../src/print/LuauPrinter.ts";
import {recoverScalarDefaultValues} from "../src/reconstruct/ScalarDefaultValues.ts";

const call=(name:string,args:Expression[]=[]):Expression=>({kind:"call",callee:ident(name),args,open:false});
const emptyGuard:Statement={kind:"if",test:call("probe",[ident("existing")]),consequent:block([]),branches:[],
  alternate:block([{kind:"assign",targets:[ident("existing")],values:[call("fallback")]}])};
const ret=(value:Expression):Statement=>({kind:"return",values:[value]});
const fn=(body:Statement[],params=["existing"]):Statement=>({
  kind:"function-decl",local:true,name:"run",params,isVararg:false,body:block(body)});
const render=(body:Statement[],params?:string[])=>printLuau(recoverScalarDefaultValues(chunk([fn(body,params)])));

it("reconstructs a private scalar default while leaving test and fallback in their branches",()=>{
  const before=chunk([fn([emptyGuard,ret(ident("existing"))])]);
  const after=recoverScalarDefaultValues(before);
  expect(printLuau(after)).toContain("existing = if probe(existing) then existing else fallback()");
  expect(printLuau(before)).toContain("    else\n        existing = fallback()");
});

it("does not introduce a write to a global or captured target",()=>{
  expect(render([emptyGuard,ret(ident("existing"))],[])).toContain("    else");
  const reader:Expression={kind:"function-expr",params:[],isVararg:false,body:block([ret(ident("existing"))])};
  expect(render([{kind:"local",names:["read"],values:[reader]},emptyGuard,ret(ident("read"))])).toContain("    else");
});
