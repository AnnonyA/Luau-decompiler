import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect, it} from "vitest";
import {decompile} from "../src/decompile.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {nativeUpvalueTypes} from "../src/reconstruct/NativeFormalTypes.js";

const read = (name: string) => readFileSync(new URL("./fixtures/native-folded-operand-roles/" + name, import.meta.url));
it.each(["entry","different-role","duplicate-value","mutable","threshold"].flatMap(fixture =>
  ["O1g2+t1+y1","O2g2+t1+y1"].map(profile=>[fixture,profile] as const)
))("restores only the supported operand of an exact lexical capture (%s %s)", (fixture, profile) => {
  const file=fixture+"-"+profile+".luauc", input=read(file);
  expect(createHash("sha256").update(input).digest("hex")).toBe(
    read("sha256.txt").toString().split("\n").find(line=>line.endsWith("  "+file))?.split(" ")[0]);
  const out=decompile(input,{opcodeEncoding:"official"});
  if (!out.ok) throw Error(out.error);
  expect(out.validation).toEqual([]);
  expect(out.source).toContain("mode == RESET");
  expect(out.source).toContain("callback(RESET)");
  if (fixture==="entry"||fixture==="mutable"||fixture==="threshold") {
    expect(out.source).toContain("mode == OUTPUT");
    expect(out.source).toContain("callback(OUTPUT)");
  } else {
    expect(out.source).toContain("callback(3)");
    expect(out.source).not.toContain("callback(OUTPUT)");
    expect(out.source).not.toContain("callback(STATUS)");
  }
  if (fixture==="different-role") expect(out.source).toContain("other(3)");
  if (fixture==="threshold") expect(out.source).toMatch(/mode (?:<|>=) 0/);
  if (fixture==="mutable") expect(out.source).toContain("OUTPUT += 1");
  const native=process.env.LUVEX_NATIVE_LUAU, rosetta=process.env.LUVEX_NATIVE_ROSETTA;
  if (!native&&!rosetta) return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-folded-operand-roles-"));
  try {
    const original=join(dir,"original.luau"), output=join(dir,"output.luau");
    writeFileSync(original,read(fixture+".luau"));
    writeFileSync(output,out.source);
    if (native) expect(execFileSync(native,[output])).toEqual(execFileSync(native,[original]));
    if (rosetta&&(fixture==="entry"||fixture==="threshold")) {
      const signature=(bytes:Uint8Array,name:string)=>{
        const {module}=decodeBytecode(bytes,{opcodeEncoding:"official"});
        const fn=module.prototypes.find(p=>p.debugName===name);
        if (!fn) throw Error("missing prototype "+name);
        return [fn.upvalueNames,Array.from(nativeUpvalueTypes(fn,module.typesVersion)??[])];
      };
      const rebuilt=join(dir,"rebuilt.luauc");
      execFileSync(rosetta,["compile",output,"--profile",profile,"--output",rebuilt]);
      for (const name of ["worker","drive"]) expect(signature(readFileSync(rebuilt),name)).toEqual(signature(input,name));
    }
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
