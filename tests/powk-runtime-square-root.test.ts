import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read = (f:string) => readFileSync(new URL(`./fixtures/powk-runtime-square-root/${f}`,import.meta.url));
const profiles=["O0g1","O1g1","O2g1","O0g2","O1g2","O2g2"] as const;
it("pins the runtime POWK numeric and metamethod fixtures",()=>{
  const rows=read("sha256.txt").toString().trim().split("\n");
  expect(rows).toHaveLength(6);
  for(const row of rows){
    const [hash,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(hash);
  }
});
it.each(profiles)("preserves runtime power, signed zero, and observable metamethods in %s",profile=>{
  const r=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!r.ok)throw new Error(r.error);
  expect(r.validation).toEqual([]);
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-powk-root-"));
  try{
    const file=join(dir,"case.luau");
    const run=(s:Buffer|string)=>{
      writeFileSync(file,s);
      return execFileSync(vm,[`-O${profile[1]}`,file],{encoding:"utf8",timeout:8000});
    };
    const original=run(read("observe.luau"));
    // O0 emits general POW; O1/O2 use the distinct primitive POWK path.
    expect(original).toMatch(profile[1]==="0"
      ? /^inf\s+inf\s+-inf\s+false\s+3\s+40\.5\s+1/
      : /^-inf\s+inf\s+-inf\s+true\s+3\s+40\.5\s+1/);
    expect(run(r.source)).toBe(original);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
