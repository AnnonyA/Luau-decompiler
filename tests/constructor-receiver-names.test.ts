import {expect,it} from "vitest";
import {block,chunk,ident,lit,type Expression,type Statement} from "../src/ast/Ast.ts";
import {printLuau} from "../src/print/LuauPrinter.ts";
import {recoverConstructorReceiverNames} from "../src/reconstruct/ConstructorReceiverNames.ts";

const member=(object:string,name:string):Expression=>({kind:"property",object:ident(object),name});
const table=(fields:Extract<Expression,{kind:"table"}>["fields"]=[]):Expression=>({kind:"table",fields});
const call=(name:string,args:Expression[]):Expression=>({kind:"call",callee:ident(name),args,open:false});
const local=(name:string,init:Expression):Statement=>({kind:"local",names:[name],values:[init]});
const make=(prototype=true,captureSelf=false,exported=true)=>chunk([
  local("methods",table()),
  local("freeze",member("table","freeze")),
  local("mt",call("freeze",[table(prototype?[{name:"__index",value:ident("methods")}]:[])])),
  {kind:"function-decl",local:true,name:"Widget",params:[],isVararg:false,body:block([
    local("object",call("setmetatable",[table(),ident("mt")])),
    local("read", {kind:"function-expr",params:[],isVararg:false,
      body:block([{kind:"return",values:[member(captureSelf?"self":"object","Count")]}])}),
    {kind:"assign", targets:[member("object","Count")],values:[lit(3)]},
    {kind:"return",values:[ident("object")]},
  ])},
  {kind:"return",values:[exported?ident("Widget"):lit(0)]},
]);
it("names the newly constructed receiver through its prototypes and captured references",()=>{
  const r=printLuau(recoverConstructorReceiverNames(make(),new Set()));
  expect(r).toContain("local self = setmetatable({}, mt)");
  expect(r).toContain("return self.Count");
  expect(r).toContain("self.Count = 3");
  expect(r).toContain("return self");
});
it("keeps native names and declines other self bindings, private factories and unproved metatables",()=>{
  for(const ast of [make(false),make(true,true),make(true,false,false)])
    expect(recoverConstructorReceiverNames(ast,new Set())).toBe(ast);
  const ast=make();
  expect(recoverConstructorReceiverNames(ast,new Set(["object"]))).toBe(ast);
});

it("keeps a receiver spelled directly in a member function name",()=>{
  const ast=make();
  const fn=ast.body.statements[3];
  if(fn?.kind!=="function-decl")throw Error("fixture");
  fn.body.statements.splice(-1,0,{kind:"function-decl",name:"object.check",local:false,params:[],isVararg:false,body:block([])});
  expect(recoverConstructorReceiverNames(ast,new Set())).toBe(ast);
});
