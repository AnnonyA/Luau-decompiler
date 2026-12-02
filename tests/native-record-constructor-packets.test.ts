import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("keeps exact native multi-key templates and closure names without reabsorbing a later field write",()=>{
 const d=mkdtempSync(join(tmpdir(),"luvex-record-packet-"));
 try{
  const a=join(d,"input.luau"),b=join(d,"run.luau");
  const program=[
   'local function make(seed)',
   '  local result={left=3, run=function(p) return p+seed,nil,seed end, right="last"}',
   '  result.after = seed',
   '  return result',
   'end',
   'local a,b=make(1),make(2)',
   'for key,value in a do if type(value)~="function" then print(key,value) end end',
   'print(debug.info(a.run,"n"), a.run==b.run);print(a.run(9));print(b.run(9))',
   '',
  ].join("\n");
  for(const opt of [0,1,2]){
   const flags=["-O"+opt,"-g1","--fflags=false"];
   writeFileSync(a,program);
   const source=decompile(execFileSync(compiler!,["--binary",...flags,a]),parseQueryOptions(new URLSearchParams()));
   if(!source.ok)throw Error(source.error);
   expect(source.validation).toEqual([]);
   expect(source.source).toContain(".after =");
   expect(source.source).toContain("left = 3");
   const run=(s:string)=>{writeFileSync(b,s);return execFileSync(vm!,[...flags,b],{encoding:"utf8",timeout:5000});};
   expect(run(source.source)).toBe(run(program));
  }
 }finally{rmSync(d,{recursive:true,force:true});}
});
