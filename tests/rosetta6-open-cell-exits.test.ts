import {readFileSync,mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {describe,expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const fixture = (name:string) => readFileSync(new URL(`./fixtures/rosetta6-open-cell-exits/${name}`,import.meta.url));
const cases=["nested_close","repeat_close","nested_closed_reuse","repeat_closed_reuse"] as const;
const profiles=["O0g1","O1g1","O2g1","O0g2","O1g2","O2g2"] as const;
const sha256=(bytes:Buffer)=>createHash("sha256").update(bytes).digest("hex");

describe("native open capture cells on loop exits",()=>{
  it("pins the Luau 0.747 inputs for all six profiles",()=>{
    const manifest=fixture("sha256.txt").toString().trim().split("\n");
    expect(manifest).toHaveLength(24);
    for(const line of manifest){
      const [wanted,file]=line.split("  ");
      expect(sha256(fixture(file!)),file).toBe(wanted);
    }
  });
  it.each(cases.flatMap(name=>profiles.map(profile=>[name,profile] as const)))(
    "%s preserves captured writes and closed-slot reuse in %s",(name,profile)=>{
      const result=decompile(fixture(`${name}.${profile}.luauc`),{opcodeEncoding:"official"});
      if(!result.ok)throw new Error(result.error);
      expect(result.validation).toEqual([]);
      if(name==="nested_close"&&profile==="O1g1")expect(result.source).not.toMatch(/local _\s*=.*\+ 1000/);
      if(name==="repeat_close"&&profile==="O2g2")expect(result.source).toMatch(/\b\w+\s*\+= 1000/);
      const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
      const dir=mkdtempSync(join(tmpdir(),"luvex-open-cell-exits-"));
      try{
        const path=join(dir,"case.luau");
        const run=(source:Buffer|string)=>{
          writeFileSync(path,source);
          return execFileSync(vm,[`-O${profile[1]}`,path],{encoding:"utf8",timeout:8000});
        };
        expect(run(result.source)).toBe(run(fixture(`${name}.luau`)));
      }finally{rmSync(dir,{recursive:true,force:true});}
    });
});
