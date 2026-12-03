import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(f:string)=>readFileSync(new URL(`./fixtures/native-while-cells/${f}`,import.meta.url));
const variants=["while-outer-cell","while-private-cell"] as const;
const profiles=["O0g1","O1g1","O2g1","O0g2","O1g2","O2g2"] as const;
it("pins the native while-cell scopes and fresh-cell control",()=>{
  const rows=read("sha256.txt").toString().trim().split("\n");
  expect(rows).toHaveLength(12);
  for (const row of rows){
    const [hash,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(hash);
  }
});
it.each(variants.flatMap(variant=>profiles.map(profile=>[variant,profile] as const)))(
  "preserves while capture ownership and the zero-trip value in %s %s",(variant,profile)=>{
    const r=decompile(read(`${variant}.${profile}.luauc`),{opcodeEncoding:"official"});
    if(!r.ok)throw new Error(r.error);
    expect(r.validation).toEqual([]);
    const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
    const dir=mkdtempSync(join(tmpdir(),"luvex-while-cell-"));
    try{
      const file=join(dir,"case.luau");
      const run=(s:Buffer|string)=>{
       writeFileSync(file,s);
       return execFileSync(vm,[`-O${profile[1]}`,file],{encoding:"utf8",timeout:8000});
      };
      expect(run(r.source)).toBe(run(read(`${variant}.luau`)));
    }finally{rmSync(dir,{recursive:true,force:true});}
  });
