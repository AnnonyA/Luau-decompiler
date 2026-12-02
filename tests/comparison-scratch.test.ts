import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {readFileSync,mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.ts";

const bytes=(name:string)=>readFileSync(new URL(`./fixtures/comparison-scratch/${name}`,import.meta.url));
const native=process.env.LUVEX_NATIVE_LUAU;

it("pins exact g2 input bytes from the official compiler",()=>{
  for(const line of bytes("sha256.txt").toString().trim().split("\n")) {
    const [digest,name]=line.split("  ");
    expect(createHash("sha256").update(bytes(name!)).digest("hex")).toBe(digest);
  }
});

it.each([0,1,2])("joins only the actual scratch and preserves dynamic call order at O%sg2",level=>{
  const input=bytes(`O${level}g2.luauc`);
  const rebuilt=decompile(input,{opcodeEncoding:"official"});
  if(!rebuilt.ok)throw Error(rebuilt.error);
  expect(rebuilt.validation).toEqual([]);
  const compare=rebuilt.source.match(/local function compare\([^\n]*\n([\s\S]*?)\nend/);
  const keep=rebuilt.source.match(/local function keep\([^\n]*\n([\s\S]*?)\nend/);
  if(level>0)expect(compare?.[1]).toContain("if typeof(left) ~= typeof(right) then");
  expect(keep?.[1]).toMatch(/local value(?:: string)? = typeof\(left\)/);
  if(!native)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-comparison-scratch-"));
  try{
    writeFileSync(join(dir,"original.luau"),bytes("observations.luau"));
    writeFileSync(join(dir,"rebuilt.luau"),rebuilt.source);
    const run=(name:string)=>execFileSync(native,[`-O${level}`,"-g2",join(dir,name)],{encoding:"utf8",timeout:5000});
    const base=run("original.luau");
    expect(base).toBe("true\tfalse\ttrue\tfalse\n1,1,1,3,1,1,3,1\n");
    expect(run("rebuilt.luau")).toBe(base);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
