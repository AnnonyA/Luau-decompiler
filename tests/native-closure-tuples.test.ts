import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {nativeUpvalueTypes} from "../src/reconstruct/NativeFormalTypes.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-closure-tuples/"+name,import.meta.url));
const fixtures=["params","named","observed","separate"].flatMap(fixture=>["O2g1+t1+y1","O2g2+t1+y1"].map(profile=>({fixture,profile})));
it.each(fixtures)("recovers only the proved fresh two-closure factory ($fixture $profile)",({fixture,profile})=>{
  const file=fixture+"-"+profile+".luauc", bytes=read(file);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    read("sha256.txt").toString().split("\n").find(line=>line.endsWith("  "+file))?.split(" ")[0]);
  const result=decompile(bytes,{opcodeEncoding:"official"});
  const disabled=decompile(bytes,{opcodeEncoding:"official",recoverInlinedFunctions:false});
  if(!result.ok || !disabled.ok)throw Error("fixture failed to decode");
  expect(result.validation).toEqual([]);
  const enabled=fixture==="params"||fixture==="named";
  expect(/^local \w+, \w+ = controls\(/m.test(result.source)).toBe(enabled);
  expect(disabled.source).not.toMatch(/^local \w+, \w+ = controls\(/m);
  if(fixture === "params") {
    const nativeNames = /^local inc, clear = controls\(2, 3\)$/m;
    // G2 contains the two result scopes immediately after the cell closes.
    // The G1 image is the same optimized shape but carries no binding names.
    expect(nativeNames.test(result.source)).toBe(profile.startsWith("O2g2"));
    const camel = decompile(bytes,{opcodeEncoding:"official",nameCasing:"camelCase"});
    if(!camel.ok)throw Error("fixture failed to decode in camelCase");
    expect(camel.source).not.toMatch(nativeNames);
  }
  const vm=process.env.LUVEX_NATIVE_LUAU, compiler=process.env.LUVEX_NATIVE_ROSETTA;
  if(!vm&&!compiler)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-closure-tuples-"));
  try {
    const original=join(dir,"original.luau"), output=join(dir,"output.luau");
    writeFileSync(original,read(fixture+".luau"));
    writeFileSync(output,result.source);
    if(vm) expect(execFileSync(vm,[output])).toEqual(execFileSync(vm,[original]));
    if(compiler&&enabled) {
      const path=join(dir,"rebuilt.luauc");
      execFileSync(compiler,["compile",output,"--profile",profile,"--output",path]);
      const signature=(chunk:Uint8Array)=>{
        const {module}=decodeBytecode(chunk,{opcodeEncoding:"official"});
        return module.prototypes.map(p=>[p.numParams,p.numUpvalues,[...nativeUpvalueTypes(p,module.typesVersion)??[]]]);
      };
      expect(signature(readFileSync(path))).toEqual(signature(bytes));
    }
  } finally {rmSync(dir,{recursive:true,force:true});}
});
