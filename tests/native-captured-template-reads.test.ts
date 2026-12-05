import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {nativeUpvalueTypes} from "../src/reconstruct/NativeFormalTypes.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-captured-template-reads/"+name,import.meta.url));
it.each(["entry","escaped","dynamic"].flatMap(fixture=>["O2g1+t1+y1","O2g2+t1+y1"].map(profile=>[fixture,profile] as const)))
  ("retains only proved packed-template field accesses (%s %s)",(fixture,profile)=>{
    const name=fixture+"-"+profile+".luauc", input=read(name);
    expect(createHash("sha256").update(input).digest("hex")).toBe(
      read("sha256.txt").toString().split("\n").find(l=>l.endsWith("  "+name))?.split(" ")[0]);
    const out=decompile(input,{...parseQueryOptions(new URLSearchParams()),opcodeEncoding:"official"});
    if (!out.ok) throw Error(out.error);
    expect(out.validation).toEqual([]);
    const start=out.source.indexOf("local function choose(");
    expect(start).toBeGreaterThan(0);
    const fn=out.source.slice(start,out.source.indexOf("\nend",start));
    expect(fn.includes("local record, record2 =")).toBe(fixture==="entry");
    if(fixture==="entry")expect(fn).toContain("record2.Desired");
    if(fixture==="dynamic")expect(fn).toContain('[stateKey or "Desired"]');
    const native=process.env.LUVEX_NATIVE_LUAU, stock=process.env.LUVEX_NATIVE_ROSETTA;
    if (!native&&!stock) return;
    const dir=mkdtempSync(join(tmpdir(),"luvex-native-template-reads-"));
    try {
      const original=join(dir,"original.luau"), output=join(dir,"output.luau");
      writeFileSync(original,read(fixture+".luau"));
      writeFileSync(output,out.source);
      if (native) {
        const result=execFileSync(native,[output]);
        expect(result).toEqual(execFileSync(native,[original]));
        if(fixture==="escaped")expect(result.toString()).toContain("left\ttrue\nright\ttrue\n");
      }
      if (stock&&fixture==="entry"){
        const sig=(data:Uint8Array)=>{
          const {module}=decodeBytecode(data,{opcodeEncoding:"official"});
          return module.prototypes.map(p=>Array.from(nativeUpvalueTypes(p,module.typesVersion)??[]));
        };
        const rebuilt=join(dir,"rebuilt.luauc");
        execFileSync(stock,["compile",output,"--profile",profile,"--output",rebuilt]);
        expect(sig(readFileSync(rebuilt))).toEqual(sig(input));
      }
    } finally {rmSync(dir,{recursive:true,force:true});}
  });
