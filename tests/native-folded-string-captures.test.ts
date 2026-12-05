import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {nativeUpvalueTypes} from "../src/reconstruct/NativeFormalTypes.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-folded-string-captures/"+name,import.meta.url));
it.each(["entry","different-role","ambiguous","mutated"].flatMap(fixture=>
  ["O1g2+t1+y1","O2g2+t1+y1"].map(profile=>[fixture,profile] as const)))
  ("keeps authenticated string captures and unmodified argument arity (%s %s)",(fixture,profile)=>{
    const name=fixture+"-"+profile+".luauc", input=read(name);
    expect(createHash("sha256").update(input).digest("hex")).toBe(
      read("sha256.txt").toString().split("\n").find(l=>l.endsWith("  "+name))?.split(" ")[0]);
    const out=decompile(input,{...parseQueryOptions(new URLSearchParams()),opcodeEncoding:"official"});
    if (!out.ok) throw Error(out.error);
    expect(out.validation).toEqual([]);
    const ends=fixture==="entry"||fixture==="mutated";
    expect(out.source.includes("string.format(MESSAGE, args(condition))")).toBe(ends);
    expect(out.source.includes('string.format(MESSAGE, "fixed", 10)')).toBe(ends);
    if (fixture==="different-role") expect(out.source).toContain('print("%s <%d>")');
    if (fixture==="ambiguous") expect(out.source).not.toContain("string.format(ALTERNATE,");
    if (fixture==="mutated") expect(out.source).toContain('MESSAGE = "%s [%d]"');
    const native=process.env.LUVEX_NATIVE_LUAU, stock=process.env.LUVEX_NATIVE_ROSETTA;
    if (!native&&!stock) return;
    const dir=mkdtempSync(join(tmpdir(),"luvex-folded-string-captures-"));
    try {
      const original=join(dir,"original.luau"), output=join(dir,"output.luau");
      writeFileSync(original,read(fixture+".luau"));
      writeFileSync(output,out.source);
      if (native) {
        const actual=execFileSync(native,[output]);
        expect(actual).toEqual(execFileSync(native,[original]));
        expect(actual.toString()).toContain("arguments\ttrue\nopen <7>\n");
      }
      if (stock&&ends) {
        const sig=(data:Uint8Array)=>{
          const {module}=decodeBytecode(data,{opcodeEncoding:"official"});
          const fn=module.prototypes.find(p=>p.debugName==="formatChoice");
          if (!fn) throw Error("missing formatChoice");
          return [fn.upvalueNames,Array.from(nativeUpvalueTypes(fn,module.typesVersion)??[])];
        };
        const replay=join(dir,"replay.luauc");
        execFileSync(stock,["compile",output,"--profile",profile,"--output",replay]);
        expect(sig(readFileSync(replay))).toEqual(sig(input));
      }
    } finally {rmSync(dir,{recursive:true,force:true});}
  });
