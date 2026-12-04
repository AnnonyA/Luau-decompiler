import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect, it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {nativeUpvalueTypes} from "../src/reconstruct/NativeFormalTypes.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-appended-table-closure/"+name,import.meta.url));

it.each(["record","exposed","overwritten"].flatMap(fixture=>
  ["O0g2+t1+y1","O1g2+t1+y1","O2g2+t1+y1"].map(profile=>[fixture,profile] as const)
))("only rejoins a proven private constructor closure (%s %s)",(fixture,profile)=>{
  const name=fixture+"-"+profile+".luauc", input=read(name);
  expect(createHash("sha256").update(input).digest("hex")).toBe(
    read("sha256.txt").toString().split("\n").find(l=>l.endsWith("  "+name))?.split(" ")[0]);
  const out=decompile(input,{...parseQueryOptions(new URLSearchParams()),opcodeEncoding:"official"});
  if (!out.ok) throw Error(out.error);
  expect(out.validation).toEqual([]);
  if (fixture==="record"&&!profile.startsWith("O0")) {
    expect(out.source).toMatch(/\n    \["table"\] = function\(value\)\n/);
    expect(out.source).not.toMatch(/dispatch(?:\.table|\["table"\])\s*=/);
  }
  if (fixture==="exposed") {
    const write=out.source.search(/dispatch(?:\.table|\["table"\])\s*=/);
    const expose=out.source.search(/\bsetmetatable\d*\(dispatch/);
    expect(expose).toBeGreaterThanOrEqual(0);
    expect(write).toBeGreaterThan(expose);
  }
  if (fixture==="overwritten") {
    expect(out.source).toContain("return 50");
    expect(out.source).toMatch(/dispatch(?:\.table|\["table"\])\s*=/);
  }
  const native=process.env.LUVEX_NATIVE_LUAU, stock=process.env.LUVEX_NATIVE_ROSETTA;
  if (!native&&!stock) return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-appended-table-closure-"));
  try {
    const original=join(dir,"original.luau"), output=join(dir,"output.luau");
    writeFileSync(original,read(fixture+".luau"));
    writeFileSync(output,out.source);
    if (native) {
      const wanted=execFileSync(native,[original]), got=execFileSync(native,[output]);
      expect(got).toEqual(wanted);
      if (fixture==="exposed") expect(got.toString()).toContain("write\ttable");
      expect(got.toString()).toContain('1\tnil\t"item"="x"');
    }
    if (stock&&fixture==="record") {
      const signature=(data:Uint8Array)=>{
        const {module}=decodeBytecode(data,{opcodeEncoding:"official"});
        return module.prototypes.map(p=>Array.from(nativeUpvalueTypes(p,module.typesVersion)??[]));
      };
      const rebuilt=join(dir,"rebuilt.luauc");
      execFileSync(stock,["compile",output,"--profile",profile,"--output",rebuilt]);
      expect(signature(readFileSync(rebuilt))).toEqual(signature(input));
    }
  } finally {rmSync(dir,{recursive:true,force:true});}
});
