import {expect,it} from "vitest";
import {block,chunk,ident,lit,type Expression,type Statement} from "../src/ast/Ast.ts";
import {printLuau} from "../src/print/LuauPrinter.ts";
import {recoverNumericArrayRoles} from "../src/reconstruct/NumericArrayRoles.ts";

const index=(base:string):Expression=>({kind:"index",table:ident(base),key:ident("i")});
const length:Expression={kind:"unary",op:"#",argument:ident("list")};
const make=(base:string,shadow=false,exported=true)=>chunk([{
  kind:"function-decl",local:true,name:"walk",params:["list","other"],isVararg:false,body:block([{
    kind:"numeric-for",name:"i",start:lit(1),stop:length,body:block([
      ...(shadow?[{kind:"local",names:["i"],values:[lit(1)]} as Statement]:[]),
      {kind:"local",names:["item"],values:[index(base)]},
    ]),
  }]),
},...(exported?[{kind:"return",values:[ident("walk")]} as Statement]:[])]);
it("requires the same length-bearing formal and the same numerical loop index",()=>{
  const ast=make("list");
  const result=printLuau(recoverNumericArrayRoles(ast,new Set()));
  expect(result).toContain("walk(array, other)");
  expect(result).toContain("for i = 1, #array");
  expect(result).toContain("local item = array[i]");
  for(const no of [make("other"),make("list",true),make("list",false,false)])expect(recoverNumericArrayRoles(no,new Set())).toBe(no);
  expect(recoverNumericArrayRoles(ast,new Set(["list"]))).toBe(ast);
});

it("does not partially rename a formal also printed in a named member declaration",()=>{
  const ast=make("list");
  const fn=ast.body.statements[0];
  if(fn?.kind!=="function-decl")throw Error("fixture");
  fn.body.statements.push({kind:"function-decl",name:"list.decorate",local:false,params:[],isVararg:false,body:block([])});
  expect(recoverNumericArrayRoles(ast,new Set())).toBe(ast);
});
