import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {decompile} from "../src/decompile.ts";
import {expect,it} from "vitest";
import {block,chunk,ident,lit,type Expression,type Statement} from "../src/ast/Ast.ts";
import {printLuau} from "../src/print/LuauPrinter.ts";
import {analyzeCallBoundaries} from "../src/print/CallBoundaries.ts";

const target=(values:Expression[]): Extract<Statement,{kind:"function-decl"}>=>({
  kind:"function-decl",local:true,name:"produce",params:[],isVararg:false,
  body:block([{kind:"return",values}]),
});
const call:Expression={kind:"call",callee:ident("produce"),args:[],open:false,preserveBoundary:true};
const ret=(value:Expression):Statement=>({kind:"return",values:[value]});
it("prints a direct tail call when a local callee explicitly returns a pack",()=>{
  expect(printLuau(chunk([target([lit(2),lit(null),lit(9)]),ret(call)]))).toContain("return produce()");
});
it("preserves the inlining fence for scalar, grouped, fixed or multiply owned calls",()=>{
  expect(printLuau(chunk([target([lit(2)]),ret(call)]))).toContain("return (true and produce)()");
  const multi=target([lit(2),lit(null)]);
  expect(printLuau(chunk([multi,ret({kind:"paren",expression:call})]))).toContain("(true and produce)()");
  expect(printLuau(chunk([multi,{kind:"local",names:["result"],values:[call]},ret(call)])))
    .toContain("return (true and produce)()");
});

const bytes=(name:string)=>readFileSync(new URL(`./fixtures/open-return-boundary/${name}`,import.meta.url));
const native=process.env.LUVEX_NATIVE_LUAU;
it("pins all open-tail compiler inputs",()=>{
  for(const line of bytes("sha256.txt").toString().trim().split("\n")){
    const [hash,name]=line.split("  ");
    expect(createHash("sha256").update(bytes(name!)).digest("hex")).toBe(hash);
  }
});
it.each([0,1,2].flatMap(o=>[1,2].map(g=>({o,g}))))("preserves open returns and observable scalar frames at O$o g$g",({o,g})=>{
  const r=decompile(bytes(`O${o}g${g}.luauc`),{opcodeEncoding:"official"});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  expect(r.source).toMatch(/return produce\(\w+\)/);
  expect(r.source).toContain("return (true and scalar)()");
  if(!native)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-open-return-"));
  try{
    writeFileSync(join(dir,"original.luau"),bytes("observations.luau"));
    writeFileSync(join(dir,"rebuilt.luau"),r.source);
    const run=(name:string)=>execFileSync(native,[`-O${o}`,`-g${g}`,join(dir,name)],{encoding:"utf8",timeout:5000});
    const original=run("original.luau");
    expect(original).toBe("3\tproduce\tnil\t9\n2\tnil\tproduce\n1\tscalar\n");
    expect(run("rebuilt.luau")).toBe(original);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it("recovers open call tails without reopening scalar or potentially fixed argument positions", () => {
  const invoke=(): Extract<Expression,{kind:"call"}>=>({
    kind:"call",callee:ident("produce"),args:[],open:false,preserveBoundary:true,
  });
  const observed=invoke(), lastItem=invoke(), methodArg=invoke(), protectedArg=invoke();
  const firstItem=invoke(), keyedItem=invoke(), nonFinalArg=invoke(), groupedArg=invoke(), builtinArg=invoke(), inlineArg=invoke();
  const expr=(expression:Expression):Statement=>({kind:"expression-stmt",expression});
  const table=(fields:Extract<Expression,{kind:"table"}>["fields"]):Statement=>({
    kind:"local",names:["result"],values:[{kind:"table",fields}],
  });
  const callTo=(name:string,args:Expression[],preserveBoundary=false):Expression=>({
    kind:"call",callee:ident(name),args,open:true,preserveBoundary,
  });
  const body=chunk([
    target([lit(2),lit(null),lit(9)]),
    {...target([lit(1)]),name:"inlineable"},
    table([{value:lastItem}]),
    table([{value:firstItem},{value:lit(7)}]),
    table([{name:"key",value:keyedItem}]),
    expr({kind:"method-call",object:ident("object"),name:"consume",args:[methodArg],open:true}),
    expr(callTo("print",[observed])),
    expr(callTo("callee",[protectedArg],true)),
    expr(callTo("print",[nonFinalArg,lit(0)])),
    expr(callTo("print",[{kind:"paren",expression:groupedArg}])),
    expr(callTo("type",[builtinArg])),
    expr(callTo("inlineable",[inlineArg])),
  ]);
  const {direct}=analyzeCallBoundaries(body.body);
  for (const e of [observed,lastItem,methodArg,protectedArg]) expect(direct.has(e)).toBe(true);
  for (const e of [firstItem,keyedItem,nonFinalArg,groupedArg,builtinArg,inlineArg]) expect(direct.has(e)).toBe(false);
});

const positions=(name:string)=>readFileSync(new URL(`./fixtures/open-result-positions/${name}`,import.meta.url));
it("pins the open-result position bytecodes",()=>{
  for(const line of positions("sha256.txt").toString().trim().split("\n")){
    const [hash,name]=line.split("  ");
    expect(createHash("sha256").update(positions(name!)).digest("hex")).toBe(hash);
  }
});

it.each([0,1,2].flatMap(o=>[1,2].map(g=>({o,g}))))("retains effect order and nil in expanded and scalar call positions at O$o g$g",({o,g})=>{
  const r=decompile(positions(`O${o}g${g}.luauc`),{opcodeEncoding:"official"});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  expect(r.source).toMatch(/packet\("array"\)/);
  expect(r.source).toMatch(/packet\("method argument"\)/);
  expect(r.source).toMatch(/packet\("last argument"\)/);
  if(!native)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-open-position-"));
  try{
    writeFileSync(join(dir,"original.luau"),positions("original.luau"));
    writeFileSync(join(dir,"rebuilt.luau"),r.source);
    const run=(name:string)=>execFileSync(native,[`-O${o}`,`-g${g}`,join(dir,name)],{encoding:"utf8",timeout:5000});
    const original=run("original.luau");
    expect(original).toContain("method\t3\tfirst\tnil\tlast\n");
    expect(original).toContain("method\t1\tfirst\nmethod\t2\tfirst\tfixed\n");
    expect(run("rebuilt.luau")).toBe(original);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
