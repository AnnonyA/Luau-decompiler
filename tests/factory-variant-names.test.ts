import {expect,it} from "vitest";
import {chunk,ident,type Expression,type Statement} from "../src/ast/Ast.ts";
import {printLuau} from "../src/print/LuauPrinter.ts";
import {recoverFactoryVariantNames} from "../src/reconstruct/FactoryVariantNames.ts";

const member=(object:Expression,name:string):Expression=>({kind:"property",object,name});
const call=(name:string,args:Expression[]):Expression=>({kind:"call",callee:ident(name),args,open:false});
const local=(name:string,init:Expression):Statement=>({kind:"local",names:[name],values:[init]});
const moduleFor=(variant="StubBackend",prefix:Statement[]=[])=>chunk([
  ...prefix,local("createEngine",call("require",[member(ident("script"),"createEngine")])),
  local(variant,call("require",[member(ident("script"),variant)])),
  local("engine",call("createEngine",[ident(variant)])),
  {kind:"return",values:[member(ident("engine"),"Status")]},
]);
it("carries a proved imported adapter variant into the factory product name",()=>{
  const ast=moduleFor();
  const source=printLuau(recoverFactoryVariantNames(ast,new Set()));
  expect(source).toContain("local stubEngine = createEngine(StubBackend)");
  expect(source).toContain("return stubEngine.Status");
  expect(printLuau(ast)).toContain("return engine.Status");
});
it("keeps production, explicit debug and shadowed loader names",()=>{
  for(const ast of [moduleFor("RealBackend"),moduleFor("StubBackend",[local("require",ident("loader"))])])
    expect(recoverFactoryVariantNames(ast,new Set())).toBe(ast);
  const native=moduleFor();
  expect(recoverFactoryVariantNames(native,new Set(["engine"]))).toBe(native);
});

it("does not partially rename an adapter used as a named member declaration's receiver",()=>{
  const ast=moduleFor();
  ast.body.statements.splice(-1,0,{kind:"function-decl",name:"engine.check",local:false,params:[],isVararg:false,body:{kind:"block",statements:[]}});
  expect(recoverFactoryVariantNames(ast,new Set())).toBe(ast);
});
