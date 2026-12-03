import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(f:string)=>readFileSync(new URL(`./fixtures/native-rounded-power/${f}`,import.meta.url));
const profiles=["O0g1","O1g1","O2g1","O0g2","O1g2","O2g2"] as const;
it("pins the cube and metamethod bytecode",()=>{
  const rows=read("sha256.txt").toString().trim().split("\n");
  expect(rows).toHaveLength(6);
  for(const line of rows){
    const [hash,file]=line.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(hash);
  }
});
it.each(profiles)("keeps the VM multiplication order and one metamethod call in %s",profile=>{
  const r=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!r.ok)throw new Error(r.error);
  expect(r.validation).toEqual([]);
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-rounded-power-"));
  try{
    const file=join(dir,"case.luau");
    const run=(s:Buffer|string)=>{
      writeFileSync(file,s);
      return execFileSync(vm,[`-O${profile[1]}`,file],{encoding:"utf8",timeout:8000});
    };
    const want=run(read("observe.luau"));
    expect(want).toMatch(/\s4\s1\s*$/);
    expect(run(r.source)).toBe(want);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
