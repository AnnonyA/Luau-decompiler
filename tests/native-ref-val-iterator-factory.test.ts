import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {nativeUpvalueTypes} from "../src/reconstruct/NativeFormalTypes.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-ref-val-iterator-factory/"+name,import.meta.url));
it.each(["entry","effect","state"].flatMap(fixture=>["O2g1+t1+y1","O2g2+t1+y1"].map(profile=>[fixture,profile] as const)))
  ("reuses a pure iterator's fresh cell, not its closure object (%s %s)",(fixture,profile)=>{
    const name=fixture+"-"+profile+".luauc", input=read(name);
    expect(createHash("sha256").update(input).digest("hex")).toBe(
      read("sha256.txt").toString().split("\n").find(l=>l.endsWith("  "+name))?.split(" ")[0]);
    const opts={...parseQueryOptions(new URLSearchParams()),opcodeEncoding:"official" as const};
    const out=decompile(input,opts);
    if (!out.ok) throw Error(out.error);
    expect(out.validation).toEqual([]);
    expect(/\bin \(?sequence\(7\)\)? do/.test(out.source)).toBe(fixture==="entry");
    if (fixture==="effect") expect(out.source).toContain('print("alloc", 7)');
    if (fixture==="state") expect(out.source).toContain('end, "bound", 4 do');
    if(fixture==="entry"){
      const disabled=decompile(input,{...opts,recoverInlinedFunctions:false});
      if(!disabled.ok)throw Error(disabled.error);
      expect(disabled.source).not.toMatch(/\bin \(?sequence\(7\)\)? do/);
    }
    const native=process.env.LUVEX_NATIVE_LUAU, stock=process.env.LUVEX_NATIVE_ROSETTA;
    if (!native&&!stock) return;
    const dir=mkdtempSync(join(tmpdir(),"luvex-ref-val-iterator-"));
    try {
      const original=join(dir,"original.luau"), output=join(dir,"output.luau");
      writeFileSync(original,read(fixture+".luau"));
      writeFileSync(output,out.source);
      if (native) {
        const result=execFileSync(native,[output]);
        expect(result).toEqual(execFileSync(native,[original]));
        expect(result.toString()).toContain(fixture==="state"?"trip\t5\tbound\t10":"trip\t5\tnil\t10");
      }
      if (stock&&fixture==="entry") {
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
