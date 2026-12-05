import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { boundLocalLifetimes } from "../src/reconstruct/LocalLifetimes.js";
import { type Chunk, type Statement } from "../src/ast/Ast.js";
import { printLuau } from "../src/print/LuauPrinter.js";

const id=(name:string)=>({kind:"identifier",name} as const);
const lit=(value:number)=>({kind:"literal",value} as const);
const testChunk=():Chunk=>{
  const n=206;
  const constants:Statement[]=Array.from({length:n},(_,i)=>({
    kind:"local",names:[`val${i}`],values:[{kind:"binary",op:"%",left:lit(1000+i),right:lit(311)}],
  }));
  return {kind:"chunk",body:{kind:"block",statements:[
    ...constants,
    {kind:"local",names:["changed"],values:[lit(7)]},
    {kind:"assign",targets:[id("changed")],values:[lit(33)]},
    {kind:"local",names:["captured"],values:[lit(12)]},
    {kind:"function-decl",name:"readCapture",local:true,params:[],isVararg:false,body:{kind:"block",statements:[{kind:"return",values:[id("captured")]}]}},
    {kind:"return",values:[id("changed"),{kind:"call",callee:id("readCapture"),args:[]},
      {kind:"table",fields:Array.from({length:n},(_,i)=>({value:id(`val${i}`)}))}]},
  ]}};
};

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("substitutes closed immutable integers, retaining changed and captured bindings",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-constant-pressure-"));
  try{
    const source=printLuau(boundLocalLifetimes(testChunk()));
    expect(source).not.toMatch(/local val\d+/);
    expect(source).toMatch(/local changed = 7/);
    expect(source).toMatch(/local captured = 12/);
    const path=join(dir,"pressure.luau");
    writeFileSync(path,`local a, b, t = (function()\n${source}\nend)()\nprint(a, b, #t, t[1], t[206])\n`);
    expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!,[path],{encoding:"utf8",timeout:10000}).trim()).toBe("33\t12\t206\t67\t272");
  }finally{rmSync(dir,{recursive:true,force:true});}
});
