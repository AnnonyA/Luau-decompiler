import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {nativeUpvalueTypes} from "../src/reconstruct/NativeFormalTypes.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-captured-nil-comparisons/"+name,import.meta.url));
it.each(["O0g1+t1+y1","O0g2+t1+y1"])("preserves actual nil captures and original ordered reads (%s)", profile=>{
  const name="entry-"+profile+".luauc", input=read(name);
  expect(createHash("sha256").update(input).digest("hex")).toBe(
    read("sha256.txt").toString().split("\n").find(l=>l.endsWith("  "+name))?.split(" ")[0]);
  const out=decompile(input,{...parseQueryOptions(new URLSearchParams()),opcodeEncoding:"official"});
  if (!out.ok) throw Error(out.error);
  expect(out.validation).toEqual([]);
  expect(out.source).toMatch(/function greater\(\)[^]*?return \w+ > \w+/);
  expect(out.source).toMatch(/function writtenOrder\(\)[^]*?return \w+ < \w+/);
  expect(out.source).toMatch(/function address\(\)[^]*?return \w+\.field/);
  const native=process.env.LUVEX_NATIVE_LUAU, stock=process.env.LUVEX_NATIVE_ROSETTA;
  if (!native&&!stock) return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-captured-nil-"));
  try {
    const original=join(dir,"original.luau"), output=join(dir,"output.luau");
    writeFileSync(original,read("entry.luau"));
    writeFileSync(output,out.source);
    if (native) {
      const actual=execFileSync(native,[output]);
      expect(actual).toEqual(execFileSync(native,[original]));
      expect(actual.toString()).toContain("nil-index\tfalse\tattempt to index nil");
    }
    if (stock) {
      const sig=(data:Uint8Array)=>{
        const {module}=decodeBytecode(data,{opcodeEncoding:"official"});
        return module.prototypes.filter(p=>["less","greater","writtenOrder","address"].includes(p.debugName??""))
          .map(p=>[p.debugName,p.upvalueNames,Array.from(nativeUpvalueTypes(p,module.typesVersion)??[])]);
      };
      const rebuilt=join(dir,"rebuilt.luauc");
      execFileSync(stock,["compile",output,"--profile",profile,"--output",rebuilt]);
      expect(sig(readFileSync(rebuilt))).toEqual(sig(input));
    }
  } finally {rmSync(dir,{recursive:true,force:true});}
});
