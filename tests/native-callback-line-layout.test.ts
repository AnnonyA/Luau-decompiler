import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read = (f:string) => readFileSync(new URL("./fixtures/native-callback-line-layout/"+f,import.meta.url));

it.each(["O0g1+l1","O1g2+l1"])("preserves one native error-line shift across adjacent callback calls (%s)",profile=>{
  const file=profile+".luauc", bytes=read(file);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    read("sha256.txt").toString().split("\n").find(line=>line.endsWith("  "+file))?.split(" ")[0]);
  const result=decompile(bytes,{opcodeEncoding:"official"});
  if (!result.ok) throw Error(result.error);
  expect(result.validation).toEqual([]);
  const calls=(source:string)=>source.split("\n").flatMap((line,index)=>
    /\"(?:first|middle|last)\", function\(/.test(line)?[index]:[]);
  const actual=calls(result.source), originalSource=read("probe.luau").toString(), original=calls(originalSource);
  expect(actual).toHaveLength(3);
  expect(actual.map(i=>i-actual[0]!)).toEqual(original.map(i=>i-original[0]!));
  expect(result.source).toMatch(/^local \w+ = \{\}; .*"last", function\(/m);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if (!vm) return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-callback-line-layout-"));
  try {
    const path=join(dir,"runner.luau");
    const run=(source:string)=>{
      writeFileSync(path,`assert(loadstring([====[\n${source}\n]====], "@prog"))()\n`);
      return execFileSync(vm,[path],{encoding:"utf8"});
    };
    const want=run(originalSource), got=run(result.source), line=/prog:(\d+):/g;
    expect(got.replace(line,"prog:?:")).toBe(want.replace(line,"prog:?:"));
    const find=(text:string)=>Array.from(text.matchAll(line),group=>Number(group[1]));
    const originalLines=find(want), renderedLines=find(got);
    expect(originalLines).toHaveLength(3);
    expect(renderedLines).toHaveLength(3);
    expect(new Set(renderedLines.map((n,i)=>n-originalLines[i]!)).size).toBe(1);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

it.each(["generated", "authored", "different line"] as const)(
  "does not charge a line for a generated lifetime wrapper around a proved callback (%s)", async kind=>{
    const {block,chunk,ident,lit}=await import("../src/ast/Ast.js");
    const {printLuau}=await import("../src/print/LuauPrinter.js");
    const loop=chunk([{kind:"do", ...(kind!=="authored"?{generatedLifetimeScope:true as const}:{}),
      body:block([{kind:"local",names:["status","message"],values:[{
        kind:"call",callee:ident("pcall"),open:false,nativeSourceLine:9,
        evaluation:{ownerProtoId:0,pc:2,operandPcs:[]},args:[{
          kind:"function-expr",params:[],isVararg:false,
          line:kind==="different line"?10:9,nativeSingleLineBody:true,nativeLastBodyLine:9,
          creationSite:{ownerProtoId:0,pc:0},body:block([{kind:"return",values:[lit(14)]}]),
        }],
      }]}])}]);
    expect(printLuau(loop).startsWith("do local status, message = pcall(")).toBe(kind==="generated");
    expect(printLuau(loop,{functionLineComments:true})).toMatch(/^do\n    local status, message = pcall\(/u);
  });

it.each([false,true])("preserves proved absolute callback lines across a generated header (%s)",async generated=>{
  const {block,chunk,ident,lit}=await import("../src/ast/Ast.js");
  const {printLuau}=await import("../src/print/LuauPrinter.js");
  const callee=(line:number)=>({
    kind:"function-expr" as const,params:[],isVararg:false,line,nativeSingleLineBody:true as const,
    nativeLastBodyLine:line,creationSite:{ownerProtoId:0,pc:line},
    body:block([{kind:"expression-stmt",expression:{kind:"call",callee:ident("error"),
      args:[lit("line -- in a string")],open:false}}]),
  });
  const checked=(line:number,name:string,materialized:boolean)=>({
    kind:"local" as const,names:[name+"ok",name+"error"],values:[{
      kind:"call" as const,callee:ident("pcall"),open:false,nativeSourceLine:line,
      evaluation:{ownerProtoId:0,pc:line+1,operandPcs:[]},
      args:[materialized?ident("callback"):callee(line)],
    }],
  });
  const tail=[
    checked(15,"three",false),
    {kind:"expression-stmt" as const,expression:{kind:"call" as const,callee:ident("print"),
      args:[ident("oneerror"),ident("twoerror"),ident("threeerror")],open:false}},
  ];
  const tree=chunk([
    ...Array.from({length:12},(_,i)=>({kind:"local" as const,names:["filler"+i],values:[lit(i)]})),
    {kind:"do",body:block([
      checked(10,"one",false),
      {kind:"local",names:["callback"],values:[callee(12)]},
      checked(12,"two",true),
      ...(generated?[{kind:"do" as const,generatedLifetimeScope:true as const,body:block(tail)}]:tail),
    ])},
  ]);
  const ordinary=printLuau(tree);
  const adjusted=printLuau(tree,{nativeLinePrefix:2});
  const nativeRows=adjusted.split("\n").flatMap((line,i)=>/local (?:one|two|three)ok\b/.test(line)?[i+3]:[]);
  expect(nativeRows).toEqual([10,12,15]);
  expect(adjusted).not.toBe(ordinary);
  expect(adjusted.match(/"line -- in a string"/g)).toHaveLength(3);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(vm) {
    const dir=mkdtempSync(join(tmpdir(),"luvex-line-origins-"));
    try {
      const path=join(dir,"test.luau");
      writeFileSync(path,"assert(loadstring("+JSON.stringify("\n\n"+adjusted)+', "@prog"))()\n');
      const out=execFileSync(vm,[path],{encoding:"utf8"});
      expect([...out.matchAll(/prog:(\d+):/g)].map(m=>Number(m[1]))).toEqual([10,12,15]);
    } finally {rmSync(dir,{recursive:true,force:true});}
  }
});
