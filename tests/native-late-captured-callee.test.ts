import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect, it} from "vitest";
import {decompile} from "../src/decompile.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {nativeUpvalueTypes} from "../src/reconstruct/NativeFormalTypes.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-late-captured-callee/"+name,import.meta.url));

it.each(["late","early","rebound","early-rebound"].flatMap(fixture=>
  ["O0g1+t1+y1","O0g2+t1+y1"].map(profile=>[fixture,profile] as const)
))("obeys the late or early native callee read (%s %s)",(fixture,profile)=>{
  const file=fixture+"-"+profile+".luauc", bytes=read(file);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    read("sha256.txt").toString().split("\n").find(l=>l.endsWith("  "+file))?.split(" ")[0]);
  const result=decompile(bytes,{opcodeEncoding:"official"});
  if (!result.ok) throw Error(result.error);
  expect(result.validation).toEqual([]);
  expect(result.source.includes("local branchResult = if")).toBe(fixture==="late"&&profile.startsWith("O0g1"));
  if (fixture.startsWith("early")) expect(result.source).toContain("((if ");
  const native=process.env.LUVEX_NATIVE_LUAU, stock=process.env.LUVEX_NATIVE_ROSETTA;
  if (!native&&!stock) return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-late-captured-callee-"));
  try {
    const original=join(dir,"original.luau"), output=join(dir,"output.luau");
    writeFileSync(original,read(fixture+".luau"));
    writeFileSync(output,result.source);
    if (native) expect(execFileSync(native,[output])).toEqual(execFileSync(native,[original]));
    if (stock&&(profile.startsWith("O0g2")||fixture.includes("rebound"))) {
      const signature=(data:Uint8Array)=>{
        const {module}=decodeBytecode(data,{opcodeEncoding:"official"});
        const fn=module.prototypes.find(p=>p.debugName==="checkChoice");
        if (!fn) throw Error("missing checkChoice prototype");
        return Array.from(nativeUpvalueTypes(fn,module.typesVersion)??[]);
      };
      const rebuilt=join(dir,"rebuilt.luauc");
      execFileSync(stock,["compile",output,"--profile",profile,"--output",rebuilt]);
      expect(signature(readFileSync(rebuilt))).toEqual(signature(bytes));
    }
  } finally {rmSync(dir,{recursive:true,force:true});}
});
