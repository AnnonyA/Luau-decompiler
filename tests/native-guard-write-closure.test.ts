import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {nativeFormalTypes,nativeUpvalueTypes} from "../src/reconstruct/NativeFormalTypes.js";

const fixture=(name:string)=>readFileSync(new URL("./fixtures/native-guard-write-closure/"+name,import.meta.url));
const signature=(bytes:Uint8Array)=>{
  const {module}=decodeBytecode(bytes,{opcodeEncoding:"official"});
  return module.prototypes.map(p=>[nativeFormalTypes(p,module.typesVersion),
    Array.from(nativeUpvalueTypes(p,module.typesVersion)??[])]);
};
it.each(["entry","escapes"].flatMap(name=>["O2g1+t1+y1","O2g2+t1+y1"].map(p=>[name,p] as const)))(
 "recovers only an independently proved private guard closure (%s %s)",(name,profile)=>{
  const artifact=name+"-"+profile+".luauc", input=fixture(artifact);
  const hash=createHash("sha256").update(input).digest("hex");
  expect(fixture("sha256.txt").toString()).toContain(hash+"  "+artifact);
  const actual=decompile(input,{opcodeEncoding:"official"});
  if(!actual.ok)throw Error(actual.error);
  expect(actual.validation).toEqual([]);
  expect(actual.source.includes(">= 4 and (function()")).toBe(name==="entry");
  const native=process.env.LUVEX_NATIVE_LUAU, rosetta=process.env.LUVEX_NATIVE_ROSETTA;
  if(!native&&!rosetta)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-guard-write-"));
  try {
    const original=join(dir,"original.luau"), rebuilt=join(dir,"rebuilt.luau");
    writeFileSync(original,fixture(name+".luau"));writeFileSync(rebuilt,actual.source);
    if(native)expect(execFileSync(native,[rebuilt])).toEqual(execFileSync(native,[original]));
    if(rosetta&&name==="entry"){
      const byte=join(dir,"rebuilt.luauc");
      execFileSync(rosetta,["compile",rebuilt,"--profile",profile,"--output",byte]);
      expect(signature(readFileSync(byte))).toEqual(signature(input));
    }
  } finally {rmSync(dir,{force:true,recursive:true});}
 });
