import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read = (f:string) => readFileSync(new URL(`./fixtures/rosetta6-branch-iterator-cells/${f}`,import.meta.url));
const profiles=["O0g1","O1g1","O2g1","O0g2","O1g2","O2g2"] as const;
const variants=["generic_outer","generic_fresh","branch_capture","branch_closed"] as const;
it("pins the two native captured joins and their fresh-cell controls",()=>{
  const rows=read("sha256.txt").toString().trim().split("\n");
  expect(rows).toHaveLength(24);
  for(const row of rows){
    const [hash,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(hash);
  }
});
it.each(variants.flatMap(n=>profiles.map(p=>[n,p] as const)))(
  "%s retains the correct open or closed cell in %s",(variant,profile)=>{
    const result=decompile(read(`${variant}.${profile}.luauc`),{opcodeEncoding:"official"});
    if(!result.ok)throw new Error(result.error);
    expect(result.validation).toEqual([]);
    const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
    const dir=mkdtempSync(join(tmpdir(),"luvex-captured-join-"));
    try{
      const file=join(dir,"case.luau");
      const run=(s:Buffer|string)=>{
        writeFileSync(file,s);
        return execFileSync(vm,[`-O${profile[1]}`,file],{encoding:"utf8",timeout:8000});
      };
      expect(run(result.source)).toBe(run(read(`${variant}.luau`)));
    }finally{rmSync(dir,{recursive:true,force:true});}
});
