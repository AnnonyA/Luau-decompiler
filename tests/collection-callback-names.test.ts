import {expect,it} from "vitest";
import {block,chunk,ident,lit,type Expression,type Statement} from "../src/ast/Ast.ts";
import {printLuau} from "../src/print/LuauPrinter.ts";
import {recoverCollectionCallbackNames} from "../src/reconstruct/CollectionCallbackNames.ts";

const call=(name:string,args:Expression[]):Expression=>({kind:"call",callee:ident(name),args,open:false});
const ifStmt=(test:Expression):Statement=>({kind:"if",test,consequent:block([{kind:"break"}]),branches:[]});
const test=call("callback",[ident("value"),ident("key"),ident("items")]);
const loop=(s:Statement):Statement=>({
  kind:"generic-for",names:["key","value"],iterators:[call("pairs",[ident("items")])],body:block([s]),
});
const fn=(body:Statement[]):Statement=>({
  kind:"function-decl",local:true,name:"filter",params:["items","callback"],isVararg:false,body:block(body),
});
const defaulting=(name="type"):Statement=>({
  kind:"if",test:{kind:"binary",op:"==",left:call(name,[ident("callback")]),right:lit("function")},
  consequent:block([]),branches:[],alternate:block([{kind:"assign",targets:[ident("callback")],values:[ident("eligible")]}]),
});

it("names a stripped iterator predicate through an optional callable default",()=>{
  const original=chunk([fn([defaulting(),loop(ifStmt(test))])]);
  const source=printLuau(recoverCollectionCallbackNames(original,new Set()));
  expect(source).toContain("filter(items, predicate)");
  expect(source).toContain('type(predicate) == "function"');
  expect(source).toContain("predicate = eligible");
  expect(source).toContain("if predicate(value, key, items) then");
  expect(printLuau(original)).toContain("filter(items, callback)");
});

it("keeps native names, escaping callbacks and calls that do not decide iteration",()=>{
  const inputs=[
    chunk([fn([loop({kind:"expression-stmt",expression:test})])]),
    chunk([fn([loop(ifStmt(test)),{kind:"return",values:[ident("callback")]}])]),
    chunk([fn([ifStmt(test)])]),
    chunk([fn([{kind:"local",names:["type"],values:[ident("other")]},defaulting(),loop(ifStmt(test))])]),
  ];
  for(const input of inputs)expect(recoverCollectionCallbackNames(input,new Set())).toBe(input);
  const native=chunk([fn([loop(ifStmt(test))])]);
  expect(recoverCollectionCallbackNames(native,new Set(["callback"]))).toBe(native);
});

it("requires returned-table flow or feedback into a returned accumulator for other collection callbacks",()=>{
  const array=(name:string,body:Statement[]):Statement=>({
    kind:"function-decl",local:true,name,params:["items","callback"],isVararg:false,body:block(body),
  });
  const index:Expression={kind:"index",table:ident("result"),key:ident("key")};
  const allocation:Statement={kind:"local",names:["result"],values:[{kind:"table",fields:[]}]};
  const mapped:Statement={kind:"assign",targets:[index],values:[call("callback",[ident("value")])]};
  const make=(body:Statement[])=>chunk([array("map",body)]);
  const out:Statement={kind:"return",values:[ident("result")]};
  const passed=make([allocation,loop(mapped),out]);
  expect(printLuau(recoverCollectionCallbackNames(passed,new Set()))).toContain("map(items, mapper)");
  const noReturn=make([allocation,loop(mapped),{kind:"return",values:[ident("items")]}]);
  expect(recoverCollectionCallbackNames(noReturn,new Set())).toBe(noReturn);
  const feedback:Statement={kind:"assign",targets:[ident("result")],
    values:[call("callback",[ident("result"),ident("value")])]};
  const reduce=chunk([array("reduce",[{kind:"local",names:["result"],values:[lit(0)]},loop(feedback),out])]);
  expect(printLuau(recoverCollectionCallbackNames(reduce,new Set()))).toContain("reduce(items, reducer)");
  const notFeedback:Statement={...feedback,values:[call("callback",[ident("key"),ident("value")])]};
  const control=chunk([array("reduce",[{kind:"local",names:["result"],values:[lit(0)]},loop(notFeedback),out])]);
  expect(recoverCollectionCallbackNames(control,new Set())).toBe(control);
});

it("recognizes a delegated sort comparator but refuses a shadowed table library",()=>{
  const sortCall:Expression={kind:"call",callee:{kind:"property",object:ident("table"),name:"sort"},
    args:[ident("items"),ident("p2")],open:false};
  const make=(prefix:Statement[])=>chunk([{
    kind:"function-decl",local:true,name:"sort",params:["items","p2"],isVararg:false,
    body:block([...prefix,{kind:"expression-stmt",expression:sortCall}]),
  }]);
  expect(printLuau(recoverCollectionCallbackNames(make([]),new Set()))).toContain("sort(items, comparator)");
  const shadow=make([{kind:"local",names:["table"],values:[ident("other")]}]);
  expect(recoverCollectionCallbackNames(shadow,new Set())).toBe(shadow);
});

it("does not rename a reused AST reference that also appears as a free name",()=>{
  const shared=ident("callback");
  const localUse:Expression={kind:"call",callee:shared,args:[ident("value")],open:false};
  const external:Statement={kind:"expression-stmt",expression:{kind:"call",callee:shared,args:[lit(3)],open:false}};
  const ast=chunk([fn([loop(ifStmt(localUse))]),external]);
  expect(recoverCollectionCallbackNames(ast,new Set())).toBe(ast);
});

it("names the predicate for a type-guarded conditional that writes back to the formal",()=>{
  const make=(preserved:Expression,negated=false,typeName="type")=>{
    const testExpr:Expression={kind:"binary",op:negated?"~=":"==",left:call(typeName,[ident("callback")]),right:lit("function")};
    const fallback=ident("eligible");
    const selection:Expression={kind:"if-expr",test:testExpr,consequent:negated?fallback:preserved,branches:[],alternate:negated?preserved:fallback};
    return chunk([fn([{kind:"assign",targets:[ident("callback")],values:[selection]},loop(ifStmt(test))])]);
  };
  for(const polarity of [false,true]){
    const input=make(ident("callback"),polarity);
    const output=printLuau(recoverCollectionCallbackNames(input,new Set()));
    expect(output).toContain("filter(items, predicate)");
    expect(output).toContain("predicate = if type(predicate)");
    expect(output).toContain("if predicate(value, key, items) then");
    expect(recoverCollectionCallbackNames(input,new Set(["callback"]))).toBe(input);
  }
  for(const input of [make(ident("different")),make(ident("callback"),false,"check")]){
    expect(recoverCollectionCallbackNames(input,new Set())).toBe(input);
  }
});
