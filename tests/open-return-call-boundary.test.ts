import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {decompile} from "../src/decompile.ts";
import {expect,it} from "vitest";
import {block,chunk,ident,lit,type Expression,type Statement} from "../src/ast/Ast.ts";
import {printLuau} from "../src/print/LuauPrinter.ts";

const target=(values:Expression[]):Statement=>({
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
