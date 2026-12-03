import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.ts";

const fixture=(name:string)=>readFileSync(new URL(`./fixtures/numeric-array-member/${name}`,import.meta.url));
const native=process.env.LUVEX_NATIVE_LUAU;
it("pins the compiled inputs for the named-member regression",()=>{
  for(const entry of fixture("sha256.txt").toString().trim().split("\n")){
    const [sha,name]=entry.split("  ");
    expect(createHash("sha256").update(fixture(name!)).digest("hex")).toBe(sha);
  }
});
it.each([0,1,2])("retains the numeric input and attached named member at O%sg1",o=>{
  const r=decompile(fixture(`O${o}g1.luauc`),{opcodeEncoding:"official"});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  const name=/local function decorate\((\w+)\)/.exec(r.source)?.[1];
  expect(name).toBeTruthy();
  expect(r.source).toContain(`function ${name}.extra()`);
  if(!native)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-array-member-"));
  try{
    writeFileSync(join(dir,"run.luau"),fixture("run.luau"));
    const run=(subject:Buffer|string)=>{
      writeFileSync(join(dir,"subject.luau"),subject);
      return execFileSync(native,[`-O${o}`,"-g1",join(dir,"run.luau")],{encoding:"utf8",timeout:5000});
    };
    const original=run(fixture("original.luau"));
    expect(original).toBe("7\t9\n");
    expect(run(r.source)).toBe(original);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
