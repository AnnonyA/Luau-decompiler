import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {decompile} from "../src/decompile.ts";
import {expect,it} from "vitest";
import {block,chunk,ident,lit,type Expression,type Statement} from "../src/ast/Ast.ts";
import {printLuau} from "../src/print/LuauPrinter.ts";
import {recoverCollectionPredicateContracts} from "../src/reconstruct/CollectionPredicateContracts.ts";

const call=(name:string,args:Expression[]):Expression=>({kind:"call",callee:ident(name),args,open:false});
const make=(iter="ipairs",swapped=false,optional=false)=>chunk([{
  kind:"function-decl",local:true,name:"some",params:["items","callback"],isVararg:false,returnType:"boolean",body:block([
    ...(optional?[{kind:"assign",targets:[ident("callback")],values:[{
      kind:"if-expr",test:{kind:"binary",op:"==",left:call("type",[ident("callback")]),right:lit("function")},
      consequent:ident("callback"),branches:[],alternate:ident("fallback"),
    }]} as Statement]:[]),
    {kind:"generic-for",names:["index","value"],iterators:[call(iter,[ident("items")])],
      body:block([{kind:"if",test:call("callback",[ident(swapped?"index":"value"),ident(swapped?"value":"index"),ident("items")]),
        consequent:block([{kind:"return",values:[lit(true)]}]),branches:[]}])},
    {kind:"return",values:[lit(false)]},
  ]),
},{kind:"return",values:[ident("some")]}]);

it("presents the element/key relationship but does not narrow tested values to boolean",()=>{
  expect(printLuau(recoverCollectionPredicateContracts(make())))
    .toContain("some<T>(items: { T }, callback: (value: T, index: number, array: { T }) -> any): boolean");
  expect(printLuau(recoverCollectionPredicateContracts(make("pairs",false,true))))
    .toContain("some<K, V>(items: { [K]: V }, callback: ((value: V, key: K, dictionary: { [K]: V }) -> any)?): boolean");
});
it("does not infer the signature from unknown iterators or swapped callback arguments",()=>{
  for(const ast of [make("unknown"),make("pairs",true)])expect(printLuau(recoverCollectionPredicateContracts(ast)))
    .not.toContain("some<");
});

const bytes=(name:string)=>readFileSync(new URL(`./fixtures/collection-predicate-contract/${name}`,import.meta.url));
const native=process.env.LUVEX_NATIVE_LUAU;
it("pins the exact compiled collection predicate inputs",()=>{
  for(const line of bytes("sha256.txt").toString().trim().split("\n")){
    const [hash,name]=line.split("  ");
    expect(createHash("sha256").update(bytes(name!)).digest("hex")).toBe(hash);
  }
});
it.each([0,1,2].flatMap(o=>[1,2].map(g=>({o,g}))))("retains dynamic truthiness, stop order and pack adjustment at O$o g$g",({o,g})=>{
  const input=bytes(`O${o}g${g}.luauc`);
  const r=decompile(input,{opcodeEncoding:"official"});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  expect(r.source).toMatch(/someValue<T>\(\w+: \{ T \}, \w+: \(value: T, index: number, array: \{ T \}\) -> any\): boolean/);
  if(!native)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-predicate-contract-"));
  try{
    writeFileSync(join(dir,"run.luau"),bytes("run.luau"));
    const run=(subject:Buffer|string)=>{
      writeFileSync(join(dir,"subject.luau"),subject);
      return execFileSync(native,[`-O${o}`,`-g${g}`,join(dir,"run.luau")],{encoding:"utf8",timeout:5000});
    };
    const baseline=run(bytes("original.luau"));
    expect(baseline).toBe("true\tfalse\t1,2\n");
    expect(run(r.source)).toBe(baseline);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it("infers a count only from initialized numeric state and exact updates",()=>{
  const count=(value:Expression)=>chunk([{
    kind:"function-decl",local:true,name:"count",params:["items","callback"],isVararg:false,body:block([
      {kind:"local",names:["result"],values:[lit(0)]},
      {kind:"generic-for",names:["index","value"],iterators:[call("ipairs",[ident("items")])],
        body:block([{kind:"if",test:call("callback",[ident("value"),ident("index"),ident("items")]),
          consequent:block([{kind:"compound-assign",op:"+",target:ident("result"),value}]),branches:[]}])},
      {kind:"return",values:[ident("result")]},
    ]),
  },{kind:"return",values:[ident("count")]}]);
  expect(printLuau(recoverCollectionPredicateContracts(count(lit(1)))))
    .toContain("count<T>(items: { T }, callback: (value: T, index: number, array: { T }) -> any): number");
  expect(printLuau(recoverCollectionPredicateContracts(count(ident("dynamic")))))
    .not.toContain("count<T>");
  expect(printLuau(recoverCollectionPredicateContracts(count(lit(1))))).toContain("counter += 1");
  expect(printLuau(recoverCollectionPredicateContracts(count(lit(1)),new Set(["result"])))).toContain("result += 1");
  expect(printLuau(recoverCollectionPredicateContracts(count(lit(2))))).toContain("result += 2");
});

it("recovers only key types for membership callbacks, not the ignored input values",()=>{
  const ast=chunk([{
    kind:"function-decl",local:true,name:"hasMatch",params:["items","predicate"],isVararg:false,returnType:"boolean",body:block([
      {kind:"generic-for",names:["key","_"],iterators:[call("pairs",[ident("items")])],
        body:block([{kind:"if",test:call("predicate",[ident("key"),ident("items")]),consequent:block([
          {kind:"return",values:[lit(true)]},
        ]),branches:[]}])},
      {kind:"return",values:[lit(false)]},
    ]),
  },{kind:"return",values:[ident("hasMatch")]}]);
  expect(printLuau(recoverCollectionPredicateContracts(ast)))
    .toContain("hasMatch<T>(items: { [T]: any }, predicate: (item: T, set: { [T]: any }) -> any): boolean");
});

it("recovers a nullable search index from the exact numerical loop and element",()=>{
  const makeSearch=(swapped=false)=>chunk([{
    kind:"function-decl",local:true,name:"findMatch",params:["array","predicate"],isVararg:false,body:block([
      {kind:"numeric-for",name:"i",start:lit(1),stop:{kind:"unary",op:"#",argument:ident("array")},body:block([
        {kind:"if",test:call("predicate",[{kind:"index",table:ident("array"),key:swapped?lit(9):ident("i")},ident("i"),ident("array")]),
          consequent:block([{kind:"return",values:[ident("i")]}]),branches:[]},
      ])},
      {kind:"return",values:[lit(null)]},
    ]),
  },{kind:"return",values:[ident("findMatch")]}]);
  expect(printLuau(recoverCollectionPredicateContracts(makeSearch())))
    .toContain("findMatch<T>(array: { T }, predicate: (value: T, index: number, array: { T }) -> any): number?");
  expect(printLuau(recoverCollectionPredicateContracts(makeSearch(true)))).not.toContain("findMatch<T>");
});

const searchBytes=(name:string)=>readFileSync(new URL(`./fixtures/predicate-search-contract/${name}`,import.meta.url));
it("pins the exact native search profiles",()=>{
  for(const line of searchBytes("sha256.txt").toString().trim().split("\n")){
    const [hash,name]=line.split("  ");
    expect(createHash("sha256").update(searchBytes(name!)).digest("hex")).toBe(hash);
  }
});
it.each([0,1,2].flatMap(o=>[1,2].map(g=>({o,g}))))("keeps default/offset order and no-return arity at O$o g$g",({o,g})=>{
  const r=decompile(searchBytes(`O${o}g${g}.luauc`),{opcodeEncoding:"official"});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  expect(r.source).toMatch(/findMatch<T>\(/);
  expect(r.source).toContain("): number?");
  if(!native)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-search-contract-"));
  try{
    writeFileSync(join(dir,"run.luau"),searchBytes("run.luau"));
    const run=(subject:Buffer|string)=>{
      writeFileSync(join(dir,"subject.luau"),subject);
      return execFileSync(native,[`-O${o}`,`-g${g}`,join(dir,"run.luau")],{encoding:"utf8",timeout:5000});
    };
    const baseline=run(searchBytes("original.luau"));
    expect(baseline).toBe("2\t2\t0\t1,2,2\n");
    expect(run(r.source)).toBe(baseline);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
