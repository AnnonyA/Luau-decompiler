import {expect,it} from "vitest";
import {block,chunk,ident,lit,type Expression,type Statement} from "../src/ast/Ast.ts";
import {printLuau} from "../src/print/LuauPrinter.ts";
import {recoverEqualitySearchContracts} from "../src/reconstruct/EqualitySearchContracts.ts";

const call=(kind:string):Expression=>({kind:"call",callee:{kind:"property",object:ident("table"),name:kind},
  args:[ident("p"),ident("p2")],open:false});
const make=(body:Statement[],prefix:Statement[]=[])=>chunk([...prefix,{
  kind:"function-decl",name:"locate",local:true,params:["p","p2"],isVararg:false,body:block(body),
},{kind:"return",values:[ident("locate")]}]);
const render=(ast:ReturnType<typeof make>)=>printLuau(recoverEqualitySearchContracts(ast,new Set(),true));

it("infers a broad nullable needle for native table.find but not a potentially substituted binding",()=>{
  const native:Statement={kind:"return",values:[call("find")]};
  expect(render(make([native]))).toContain("locate<T>(array: { T }, value: any?): number?");
  expect(render(make([native],[{kind:"local",names:["table"],values:[ident("fake")]}]))).not.toContain("locate<T>");
});
it("preserves the zero-value miss and checks exact inequality direction",()=>{
  const loop=(op:"=="|"~="):Statement=>({
    kind:"numeric-for",name:"i",start:lit(1),stop:{kind:"unary",op:"#",argument:ident("p")},body:block([{
      kind:"if",test:{kind:"binary",op,left:{kind:"index",table:ident("p"),key:ident("i")},right:ident("p2")},
      consequent:block([{kind:"return",values:[ident("i")]}]),branches:[],
    }]),
  });
  const zero:Statement={kind:"return",values:[]};
  const result=render(make([loop("=="),zero]));
  expect(result).toContain("locate<T>(array: { T }, value: any?): number?");
  expect(result).toMatch(/\n    return\nend/);
  expect(render(make([loop("~="),zero]))).not.toContain("locate<T>");
});
