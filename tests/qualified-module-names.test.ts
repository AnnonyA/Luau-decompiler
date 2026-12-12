import {expect,it} from "vitest";
import {createReadOnlyBindingEpoch} from "../src/analysis/Bindings.ts";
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
it("reuses a no-change snapshot and resolves a real subsequent rename from the new root",()=>{
  const ast=chunk([setup,other,title("Queue.Status","Status")]);
  const epoch=createReadOnlyBindingEpoch();
  const original=epoch(ast.body);
  expect(recoverQualifiedModuleNames(ast,new Set(["Parent"]),epoch)).toBe(ast);
  expect(epoch(ast.body)).toBe(original);
  const renamed=recoverQualifiedModuleNames(ast,new Set(),epoch);
  expect(renamed.body).not.toBe(ast.body);
  const later=epoch(renamed.body);
  expect(later).not.toBe(original);
  const fresh=later.bindings.find(binding=>binding.name==="Queue");
  expect(fresh?.reads).toHaveLength(2);
  expect(fresh?.reads.map(read=>read.node.name)).toEqual(["Queue","Queue"]);
  expect(later.bindings.some(binding=>binding.name==="Parent")).toBe(false);
  expect(printLuau(recoverQualifiedModuleNames(renamed,new Set(),epoch))).toBe(printLuau(renamed));
  expect(original.bindings.find(binding=>binding.name==="Parent")?.reads[0]?.node.name).toBe("Parent");
});
