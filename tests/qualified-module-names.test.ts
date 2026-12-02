import {expect,it} from "vitest";
import {block,chunk,ident,lit,type Expression,type Statement} from "../src/ast/Ast.ts";
import {printLuau} from "../src/print/LuauPrinter.ts";
import {recoverQualifiedModuleNames} from "../src/reconstruct/QualifiedModuleNames.ts";

const field=(object:string,name:string):Expression=>({kind:"property",object:ident(object),name});
const call=(name:string,args:Expression[]):Expression=>({kind:"call",callee:ident(name),args,open:false});
const local=(name:string,init:Expression):Statement=>({kind:"local",names:[name],values:[init]});
const title=(name:string,body:string):Statement=>({
  kind:"expression-stmt",expression:call("describe",[lit(name),{
    kind:"function-expr",params:[],isVararg:false,body:block([local("status",field("Parent",body))]),
  }]),
});
const setup=local("Parent",call("require",[field("script","Parent")]));
const other=local("push",field("Parent","push"));
it("uses a qualified title only when its body reads the named module member",()=>{
  const r=printLuau(recoverQualifiedModuleNames(chunk([setup,other,title("Queue.Status","Status")]),new Set()));
  expect(r).toContain("local Queue = require(script.Parent)");
  expect(r).toContain("Queue.push");
  expect(r).toContain("Queue.Status");
});
it("keeps native aliases and rejects mismatched, conflicting or shadowed test names",()=>{
  const proven=chunk([setup,other,title("Queue.Status","Status")]);
  expect(recoverQualifiedModuleNames(proven,new Set(["Parent"]))).toBe(proven);
  for(const ast of [
    chunk([setup,other,title("Queue.Status","Other")]),
    chunk([setup,other,title("Queue.Status","Status"),title("Other.Status","Status")]),
    chunk([local("describe",ident("fake")),setup,other,title("Queue.Status","Status")]),
  ])expect(recoverQualifiedModuleNames(ast,new Set())).toBe(ast);
});
