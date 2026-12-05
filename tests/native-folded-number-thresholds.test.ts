import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {nativeUpvalueTypes} from "../src/reconstruct/NativeFormalTypes.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-folded-number-thresholds/"+name,import.meta.url));
it.each(["entry","ambiguous","different-role"].flatMap(fixture=>
  ["O1g2+t1+y1","O2g2+t1+y1"].map(profile=>[fixture,profile] as const)))
  ("retains a uniquely proven folded numeric threshold without changing ordered comparisons (%s %s)",(fixture,profile)=>{
    const name=fixture+"-"+profile+".luauc", input=read(name);
    expect(createHash("sha256").update(input).digest("hex")).toBe(
      read("sha256.txt").toString().split("\n").find(l=>l.endsWith("  "+name))?.split(" ")[0]);
    const out=decompile(input,{...parseQueryOptions(new URLSearchParams()),opcodeEncoding:"official"});
    if (!out.ok) throw Error(out.error);
    expect(out.validation).toEqual([]);
    expect(out.source.includes("a - b > MARGIN and a + b >= MARGIN")).toBe(fixture==="entry");
    if (fixture!=="entry") expect(out.source).toContain("a - b > 0.125 and a + b >= 0.125");
    // The statically identified call argument can retain its binding even
    // when the two ordered comparison operands deliberately stay literal.
    if (fixture==="different-role") expect(out.source).toContain("notify(MARGIN)");
    const native=process.env.LUVEX_NATIVE_LUAU, stock=process.env.LUVEX_NATIVE_ROSETTA;
    if (!native&&!stock) return;
    const dir=mkdtempSync(join(tmpdir(),"luvex-folded-number-thresholds-"));
    try {
      const original=join(dir,"original.luau"), output=join(dir,"output.luau");
      writeFileSync(original,read(fixture+".luau"));
      writeFileSync(output,out.source);
      if (native) {
        const actual=execFileSync(native,[output]);
        expect(actual).toEqual(execFileSync(native,[original]));
        expect(actual.toString()).toContain("edge\tfalse");
        expect(actual.toString()).toContain("inside\ttrue");
        expect(actual.toString()).toContain("nan\tfalse");
      }
      if (stock&&(fixture==="entry"||fixture==="different-role")) {
        const sig=(data:Uint8Array)=>{
          const {module}=decodeBytecode(data,{opcodeEncoding:"official"});
          const fn=module.prototypes.find(p=>p.debugName==="between");
          if (!fn) throw Error("missing between");
          return [fn.upvalueNames,Array.from(nativeUpvalueTypes(fn,module.typesVersion)??[])];
        };
        const replay=join(dir,"replay.luauc");
        execFileSync(stock,["compile",output,"--profile",profile,"--output",replay]);
        expect(sig(readFileSync(replay))).toEqual(sig(input));
      }
    } finally {rmSync(dir,{recursive:true,force:true});}
  });
