import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(n:string)=>readFileSync(new URL("./fixtures/native-ref-argument-joins/"+n,import.meta.url));
it("pins the independent order failure and an unrelated recycled register",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [h,n]=row.split("  ");
    expect(createHash("sha256").update(read(n!)).digest("hex")).toBe(h);
  }
});
it.each(["evaluation-order","closed-cell"])("keeps copies at the original shared-cell read in %s", name=>{
  const fixed=decompile(read(name+".luauc"));
  if(!fixed.ok)throw Error(fixed.error);
  expect(fixed.validation).toEqual([]);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-joined-cell-order-"));
  try{
    const file=join(dir,"program.luau");
    writeFileSync(file,fixed.source);
    const observed=execFileSync(vm,["-O0",file],{encoding:"utf8",timeout:5000});
    const expected=name==="evaluation-order" ? read(name+".stdout").toString()
      : "7\t4\tnil\t7\n7\t5\t7\n";
    expect(observed).toBe(expected);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
