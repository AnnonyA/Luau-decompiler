import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {nativeUpvalueTypes} from "../src/reconstruct/NativeFormalTypes.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-folded-scalar-leaves/"+name,import.meta.url));
it.each(["leaf","compound"].flatMap(fixture=>["O1g2+t1+y1","O2g2+t1+y1"].map(profile=>[fixture,profile] as const)))
  ("restores only proved scalar leaves in a native return packet (%s %s)",(fixture,profile)=>{
    const name=fixture+"-"+profile+".luauc", input=read(name);
    expect(createHash("sha256").update(input).digest("hex")).toBe(
      read("sha256.txt").toString().split("\n").find(l=>l.endsWith("  "+name))?.split(" ")[0]);
    const out=decompile(input,{...parseQueryOptions(new URLSearchParams()),opcodeEncoding:"official"});
    if (!out.ok) throw Error(out.error);
    expect(out.validation).toEqual([]);
    for (const wanted of ["number + absent","absent * number","number > text","tableValue <= number","text .. tableValue","absent.field"])
      expect(out.source).toContain("return "+wanted);
    expect(out.source.includes("return number < absent")).toBe(fixture==="leaf");
    const native=process.env.LUVEX_NATIVE_LUAU, stock=process.env.LUVEX_NATIVE_ROSETTA;
    if (!native&&!stock) return;
    const dir=mkdtempSync(join(tmpdir(),"luvex-folded-scalar-leaves-"));
    try {
      const original=join(dir,"original.luau"), output=join(dir,"output.luau");
      writeFileSync(original,read(fixture+".luau"));
      writeFileSync(output,out.source);
      if (native) {
        const result=execFileSync(native,[output]);
        expect(result).toEqual(execFileSync(native,[original]));
        expect(result.toString()).toContain("nil field\tfalse | attempt to index nil");
      }
      if (stock&&fixture==="leaf") {
        const sig=(data:Uint8Array)=>{
          const {module}=decodeBytecode(data,{opcodeEncoding:"official"});
          return module.prototypes.map(p=>[p.upvalueNames,Array.from(nativeUpvalueTypes(p,module.typesVersion)??[])]);
        };
        const rebuilt=join(dir,"rebuilt.luauc");
        execFileSync(stock,["compile",output,"--profile",profile,"--output",rebuilt]);
        expect(sig(readFileSync(rebuilt))).toEqual(sig(input));
      }
    } finally {rmSync(dir,{recursive:true,force:true});}
  });
