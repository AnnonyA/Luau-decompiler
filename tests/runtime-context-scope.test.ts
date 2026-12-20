import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import type {Block, Chunk, Expression, Statement} from "../src/ast/Ast.js";
import {decompile} from "../src/decompile.js";
import {printLuau} from "../src/print/LuauPrinter.js";
import {applyRuntimeContext} from "../src/reconstruct/RuntimeContext.js";

const read=(f:string)=>readFileSync(new URL("./fixtures/runtime-context-scope/"+f, import.meta.url));
const id=(name:string):Expression=>({kind:"identifier",name});
const lit=(value:number):Expression=>({kind:"literal",value});
const body=(...statements:Statement[]):Block=>({kind:"block",statements});

it.each(["O0g2","O1g2","O2g2"])("keeps optional naming hints semantically inert on %s",profile=>{
  const file=profile+".luauc", bytes=read(file);
  expect(createHash("sha256").update(bytes).digest("hex")).toEqual(
    read("sha256.txt").toString().split("\n").find(s=>s.endsWith("  "+file))?.split(" ")[0]);
  const names={api:"Launcher",value:"count",i:"index",launch:"otherField",print:"otherGlobal"};
  const options={opcodeEncoding:"official" as const};
  const plain=decompile(bytes,options);
  const hinted=decompile(bytes,{...options,runtimeContext:{names}});
  const blocked=decompile(bytes,{...options,runtimeContext:{names:{out:"math",print:"otherGlobal"}}});
  if(!plain.ok||!hinted.ok||!blocked.ok)throw Error("required fixture did not decompile");
  expect(hinted.validation).toEqual([]);
  expect(blocked.source).toBe(plain.source);
  expect(hinted.source).not.toMatch(/otherField|otherGlobal/);
  if(profile==="O0g2"){
    expect(hinted.source).toContain("function Launcher.launch(count)");
    expect(hinted.source).toContain("for index = 1, 2 do");
    expect(hinted.source).toContain("(math.abs)(index)");
  }
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(vm){
    const dir=mkdtempSync(join(tmpdir(),"luvex-context-"));
    try{
      const path=join(dir,"run.luau");
      for(const source of [read("source.luau").toString(),plain.source,hinted.source,blocked.source]){
        writeFileSync(path,source);
        expect(execFileSync(vm,[path],{encoding:"utf8"})).toBe("true\t9\t10\t8\n");
      }
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});

it("renames declaration roots and formal uses, not fields, globals or implicit self",()=>{
  const stmt:Statement={kind:"function-decl",local:false,name:"module:render",
    params:["value"],isVararg:false,body:body({kind:"return",values:[id("self"),id("value"),id("math")]})};
  const ast:Chunk={kind:"chunk",body:body({kind:"local",names:["module"],values:[{kind:"table",fields:[]}]},stmt)};
  const result=applyRuntimeContext(ast,{moduleName:"View",names:{value:"amount",render:"miss",self:"parent",math:"otherGlobal"}});
  const source=printLuau(result);
  expect(source).toContain("function View:render(amount)");
  expect(source).toContain("return self, amount, math");
  expect(printLuau(ast)).toContain("function module:render(value)");
});

it("handles repeat locals, loop declarations, writes, shadowing and interpolation",()=>{
  const idOf=(name:string)=>({kind:"identifier" as const,name});
  const outer:Statement={kind:"local",names:["n"],values:[lit(1)]};
  const inner:Statement={kind:"local",names:["n"],values:[lit(2)]};
  const loop:Statement={kind:"generic-for",names:["k","v"],iterators:[id("items")],body:body({
    kind:"assign",targets:[id("n")],values:[id("v")],
  },{kind:"local",names:["label"],values:[{kind:"interp",parts:[{kind:"expr",value:id("k")}]}]})};
  const repeat:Statement={kind:"repeat",body:body(inner,loop),test:id("n")};
  const root:Chunk={kind:"chunk",body:body(outer,repeat,{kind:"return",values:[idOf("n")]})};
  const source=printLuau(applyRuntimeContext(root,{names:{n:"counter",k:"key",v:"value"}}));
  expect(source).toMatch(/local counter = 1/);
  expect(source).toMatch(/local counter = 2/);
  expect(source).toContain("for key, value in items do");
  expect(source).toContain("counter = value");
  expect(source).toContain("`{key}`");
  expect(source).toContain("until counter");
  expect(source).toContain("return counter");
});

it("rejects ambiguous shared references, duplicate targets and textual type dependencies",()=>{
  const shared=id("k");
  const ast:Chunk={kind:"chunk",body:body({kind:"expression-stmt",expression:shared},
    {kind:"local",names:["k"],values:[lit(1)]},{kind:"return",values:[shared]})};
  expect(applyRuntimeContext(ast,{names:{k:"next"}})).toBe(ast);
  const occupied:Chunk={kind:"chunk",body:body(
    {kind:"local",names:["a","b","k"],values:[lit(1),lit(2),lit(3)]},
    {kind:"local",names:["copy"],types:["typeof(k)"],values:[id("k")]},
    {kind:"return",values:[id("a"),id("b"),id("k"),id("copy")]})};
  expect(applyRuntimeContext(occupied,{names:{a:"dup",b:"dup",k:"fresh"}})).toBe(occupied);
});
