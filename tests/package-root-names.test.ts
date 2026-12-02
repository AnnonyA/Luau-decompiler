import {expect,it} from "vitest";
import {chunk,ident,type Expression,type Statement} from "../src/ast/Ast.ts";
import {printLuau} from "../src/print/LuauPrinter.ts";
import {recoverPackageRootNames} from "../src/reconstruct/PackageRootNames.ts";

const property=(object:Expression,name:string):Expression=>({kind:"property",object,name});
const parent:Statement={kind:"local",names:["parent"],values:[property(property(ident("script"),"Parent"),"Parent")]};
const requireAt=(local:string,name:string):Statement=>({kind:"local",names:[local],values:[{
  kind:"call",callee:ident("require"),args:[property(property(ident("parent"),"Utility"),name)],open:false,
}]});
const imports=[requireAt("mathX","MathX"),requireAt("format","Format")];
it("names a dependency-only package namespace without changing its property roles",()=>{
  const ast=chunk([parent,...imports]);
  const r=printLuau(recoverPackageRootNames(ast,new Set()));
  expect(r).toContain("local Package = script.Parent.Parent");
  expect(r).toContain("require(Package.Utility.MathX)");
  expect(r).toContain("require(Package.Utility.Format)");
  expect(printLuau(ast)).toContain("local parent =");
});
it("preserves native, repeated, nonimport and shadowed module paths",()=>{
  const input=chunk([parent,...imports]);
  expect(recoverPackageRootNames(input,new Set(["parent"]))).toBe(input);
  for(const ast of [
    chunk([parent,imports[0]!,requireAt("x","MathX")]),
    chunk([parent,...imports,{kind:"return",values:[ident("parent")]}]),
    chunk([{kind:"local",names:["require"],values:[ident("loader")]},parent,...imports]),
    chunk([{kind:"local",names:["script"],values:[ident("mock")]},parent,...imports]),
  ])expect(recoverPackageRootNames(ast,new Set())).toBe(ast);
});
