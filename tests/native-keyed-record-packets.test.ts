import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.js";

const read = (name: string) => readFileSync(new URL(`./fixtures/native-keyed-record-packets/${name}`, import.meta.url));
it.each(["O0g1", "O0g2"])("reconstructs a keyed closure and primitive tail without consuming later stores (%s)", profile => {
  const bytes = read(profile+".luauc");
  const sha = read("sha256.txt").toString().split("\n").find(x=>x.endsWith(profile+".luauc"))?.split(" ")[0];
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(sha);
  const out = decompile(bytes,{opcodeEncoding:"official"});
  if(!out.ok)throw Error(out.error);
  expect(out.validation).toEqual([]);
  expect(out.source.match(/greet = function[^}]+name = "alpha",\s+rank = 9,/g)).toHaveLength(2);
  expect(out.source).toMatch(/\.after = "separate"/);
  expect(out.source).toMatch(/\["name"\] = .*label.*\(\)/);
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"keyed-record-packet-"));
  try{
    const original=join(dir,"original.luau"), rebuilt=join(dir,"rebuilt.luau");
    writeFileSync(original,read("original.luau"));
    writeFileSync(rebuilt,out.source);
    for(const opt of ["-O0","-O1","-O2"]){
      const execute=(path:string)=>execFileSync(vm,[opt,path],{encoding:"utf8",timeout:5000});
      const trace=execute(original);
      expect(trace).toContain("4\talpha\tnil\t9\tnil\ttrue\tfalse");
      expect(trace).toContain("greet\tgreet\n");
      expect(trace).toContain("1\tdynamic\n17\tseparate");
      expect(execute(rebuilt)).toBe(trace);
    }
  }finally{rmSync(dir,{force:true,recursive:true});}
});
