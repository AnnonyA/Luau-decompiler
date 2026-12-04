import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,decodeBytecode} from "../src/index.js";
import {parseQueryOptions} from "../src/decompile.js";
import {nativeUpvalueTypes} from "../src/reconstruct/NativeFormalTypes.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-return-arm-order/"+name,import.meta.url));

it.each(["choice","reverse"].flatMap(fixture=>["O0g1+t1+y1","O0g2+t1+y1","O1g2+t1+y1"]
  .map(profile=>[fixture,profile] as const)))
  ("preserves terminal branch order, lifetimes and return arity (%s %s)",(fixture,profile)=>{
    const filename=fixture+"-"+profile+".luauc", bytes=read(filename);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(
      read("sha256.txt").toString().split("\n").find(l=>l.endsWith("  "+filename))?.split(" ")[0]);
    const result=decompile(bytes,{...parseQueryOptions(new URLSearchParams()),opcodeEncoding:"official"});
    if (!result.ok) throw Error(result.error);
    expect(result.validation).toEqual([]);
    const small=result.source.indexOf('return "early", nil, "sentinel"');
    const big=result.source.indexOf('.name, nil,');
    expect(small).toBeGreaterThan(0);expect(big).toBeGreaterThan(0);
    expect(small<big).toBe(fixture==="choice");
    const native=process.env.LUVEX_NATIVE_LUAU, stock=process.env.LUVEX_NATIVE_ROSETTA;
    if (!native&&!stock) return;
    const dir=mkdtempSync(join(tmpdir(),"luvex-native-return-arms-"));
    try {
      const original=join(dir,"original.luau"), output=join(dir,"output.luau");
      writeFileSync(original,read(fixture+".luau"));
      writeFileSync(output,result.source);
      if (native) {
        const observed=execFileSync(native,[output]);
        expect(observed).toEqual(execFileSync(native,[original]));
        expect(observed.toString()).toContain('stopped\nearly\tnil\tsentinel\nchanged\tnil\t7\n');
      }
      if (stock) {
        const sig=(data:Uint8Array)=>{
          const {module}=decodeBytecode(data,{opcodeEncoding:"official"});
          return module.prototypes.map(p=>Array.from(nativeUpvalueTypes(p,module.typesVersion)??[]));
        };
        const replay=join(dir,"replay.luauc");
        execFileSync(stock,["compile",output,"--profile",profile,"--output",replay]);
        expect(sig(readFileSync(replay))).toEqual(sig(bytes));
      }
    } finally {rmSync(dir,{recursive:true,force:true});}
  });
