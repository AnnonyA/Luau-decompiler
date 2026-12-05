import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.js";

const fixture=(name:string)=>readFileSync(new URL(`./fixtures/root-call-aliases/${name}`,import.meta.url));
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("keeps root call fences without mutating captured identity in %s",profile=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-root-alias-")),file=join(dir,"test.luau");
  try {
    for(const mode of ["capture","mutable"]){
      const name=`${mode}-${profile}.luauc`,bytes=fixture(name),opt=`-O${profile[1]}`;
      const sha=fixture("sha256.txt").toString().split("\n").find(l=>l.endsWith(name))!.split("  ")[0];
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(sha);
      const result=decompile(bytes,{opcodeEncoding:"official"});
      if(!result.ok)throw Error(result.error);
      expect(result.validation).toEqual([]);
      const activated=mode==="capture" && !profile.startsWith("O2");
      if(activated) {
        expect(result.source).toContain("local tapCall = tap");
        expect(result.source).toContain("tapCall = tapCall");
        expect(result.source).toContain("return function() return tap end");
        expect(result.source).not.toMatch(/\btap = tap\b/);
        expect(result.source).toContain("tapCall(5)");
      } else expect(result.source).not.toContain("local tapCall");
      const vm=process.env.LUVEX_NATIVE_LUAU;
      if(!vm)continue;
      const run=(source:string,level:string)=>{
        writeFileSync(file,source);
        return execFileSync(vm,[level,file],{encoding:"utf8",timeout:7000});
      };
      const expected=run(fixture(`${mode}.luau`).toString(),opt);
      expect(run(result.source,opt)).toBe(expected);
      if(activated) {
        expect(expected).toContain("tap1\ttap2\ttap3\ttap4\ttap5");
        const fenced=result.source.replace("local tapCall = tap\ntapCall = tapCall\n","")
          .replaceAll("tapCall(","(true and tap)(");
        // Luau may choose different native closure caching across
        // optimization levels even on identical source. Hold the compiler
        // level fixed when checking whether the alias changed that choice.
        for(const level of ["-O0","-O1","-O2"])expect(run(result.source,level)).toBe(run(fenced,level));
      }
    }
  } finally {rmSync(dir,{recursive:true,force:true});}
});
