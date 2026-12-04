import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {nativeUpvalueTypes} from "../src/reconstruct/NativeFormalTypes.js";

const read=(f:string)=>readFileSync(new URL("./fixtures/native-captured-record-writes/"+f,import.meta.url));
const profiles=["O1g1+t1+y1","O1g2+t1+y1","O2g2+t1+y1"];
const cases=[
  ...["writes","template","effect"].flatMap(fixture=>profiles.map(p=>({fixture,p,expected:fixture==="writes"}))),
  {fixture:"writes",p:"O2g1+t1+y1",expected:true},
  {fixture:"writes",p:"O1g2",expected:false},
];
it.each(cases)("preserves proved captured record initialization ($fixture $p)",({fixture,p,expected})=>{
  const file=fixture+"-"+p+".luauc", bytes=read(file);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    read("sha256.txt").toString().split("\n").find(line=>line.endsWith("  "+file))?.split(" ")[0]);
  const result=decompile(bytes,{opcodeEncoding:"official"});
  if (!result.ok) throw Error(result.error);
  expect(result.validation).toEqual([]);
  expect(/^\w+\.left = "alpha"$/m.test(result.source)).toBe(expected);
  expect(/^\w+\["right-value"\] = "beta"$/m.test(result.source)).toBe(expected);
  const vm=process.env.LUVEX_NATIVE_LUAU, compiler=process.env.LUVEX_NATIVE_ROSETTA;
  if(!vm&&!compiler)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-record-writes-"));
  try {
    const original=join(dir,"original.luau"), output=join(dir,"output.luau");
    writeFileSync(original,read(fixture+".luau"));
    writeFileSync(output,result.source);
    if(vm) expect(execFileSync(vm,[output])).toEqual(execFileSync(vm,[original]));
    if(compiler && expected) {
      const path=join(dir,"rebuilt.luauc");
      execFileSync(compiler,["compile",output,"--profile",p,"--output",path]);
      const slots=(artifact:Uint8Array)=>{
        const {module}=decodeBytecode(artifact,{opcodeEncoding:"official"});
        const f=module.prototypes.find(proto=>proto.debugName==="selectValue");
        if (!f) throw Error("missing selectValue");
        return [f.numUpvalues,[...nativeUpvalueTypes(f,module.typesVersion)??[]]];
      };
      expect(slots(readFileSync(path))).toEqual(slots(bytes));
    }
  } finally {rmSync(dir,{recursive:true,force:true});}
});
