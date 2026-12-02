import {expect,it} from "vitest";
import {block,chunk,ident,lit,type Expression,type Statement} from "../src/ast/Ast.ts";
import {printLuau} from "../src/print/LuauPrinter.ts";
import {recoverTestContextNames} from "../src/reconstruct/TestContextNames.ts";
import {emptyUseSummary,nameFromUses} from "../src/reconstruct/NameEvidence.ts";

const cb=(statements:Statement[]=[]):Extract<Expression,{kind:"function-expr"}>=>({
  kind:"function-expr",params:[],isVararg:false,body:block(statements),
});
const method=(name:string,args:Expression[],open=false):Statement=>({
  kind:"expression-stmt",expression:{kind:"method-call",object:ident("object"),name,args,open},
});
const make=(hasTest=true,hasExpect=true)=>chunk([{kind:"return",values:[{
  ...cb([method("Describe",[lit("suite"),cb(hasTest?[method("Test",[lit("case"),cb(hasExpect?[
    method("Expect",[{kind:"call",callee:ident("subject"),args:[],open:false}],true),
  ]:[])])]:[])])]),params:["object"],
}]}]);
it("recognizes the implicit test context through captured registration and open assertion calls",()=>{
  const source=printLuau(recoverTestContextNames(make(),new Set()));
  expect(source).toContain("return function(ctx)");
  expect(source).toContain("ctx:Describe");
  expect(source).toContain("ctx:Test");
  expect(source).toContain("ctx:Expect(subject())");
});
it("keeps an ordinary method receiver and stored debug names",()=>{
  for(const ast of [make(false),make(true,false)])expect(recoverTestContextNames(ast,new Set())).toBe(ast);
  const ast=make();
  expect(recoverTestContextNames(ast,new Set(["object"]))).toBe(ast);
});
it("requires both an element structure and a host-location field for a virtual-node role",()=>{
  const a=emptyUseSummary();
  a.fields.add("currentElement");
  expect(nameFromUses(a)).not.toBe("virtualNode");
  a.fields.add("hostObject");
  expect(nameFromUses(a)).toBe("virtualNode");
});
