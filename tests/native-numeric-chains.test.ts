import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {normalizeControlFlow} from "../src/decode/NormalizeControlFlow.js";
import {decompile,parseQueryOptions} from "../src/decompile.js";
import {nativeNumericPlan} from "../src/reconstruct/NativeNumericChain.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
const fixture=(seed:string,extra:string[]=[]):string=>{
  const code=[`local state = ${seed}`,"local function ladder()"],depth=18;
  for(let j=0;j<depth;j++)code.push(`    local function step${j}()`,`    state += ${1+j%3}`);
  code.push("    return state * 3");
  for(let j=depth-1;j>=0;j--){
    code.push("    end");
    code.push(j===0?"    return step0()":`    return step${j}() - ${j%3+1}`);
  }
  return [...code,"end",...extra,"print(ladder(), ladder(), state)",""].join("\n");
};
it.skipIf(!compiler||!vm)("rebuilds only a fully witnessed numeric chain on one private captured cell",()=>{
 const dir=mkdtempSync(join(tmpdir(),"luvex-numeric-chain-")),file=join(dir,"run.luau");
 try{
  for(const debug of [1,2]){
   const flags=["-O2","-g"+debug,"--fflags=false"];
   const compile=(s:string)=>{
    writeFileSync(file,s);return execFileSync(compiler!,["--binary",...flags,file]);
   };
   const run=(s:string)=>{
    writeFileSync(file,s);return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
   };
   const analyze=(bc:Uint8Array)=>{
    const {module}=decodeBytecode(bc,{opcodeEncoding:"official"});
    const m=normalizeControlFlow(module);return nativeNumericPlan(m,m.prototypes[m.mainProtoId]!);
   };
   const source=fixture("1"),bytes=compile(source);
   const proof=analyze(bytes);
   expect(proof?.copies.size).toBe(2);
   const result=decompile(bytes,parseQueryOptions(new URLSearchParams()));
   if(!result.ok)throw Error(result.error);
   expect(result.validation).toEqual([]);
   expect(result.source).not.toContain("closureFactories");
   expect(result.source.match(/\bladder\(/g)).toHaveLength(3);
   expect(run(result.source)).toBe(run(source));
   for(const other of [fixture('tonumber("1")'),fixture("1",["local function change(n) state=n end","print(type(change))"])]){
    const raw=compile(other);
    expect(analyze(raw)).toBeUndefined();
   }
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
