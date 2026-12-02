import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("distinguishes assigning an anonymous field from a named function statement",()=>{
 const dir=mkdtempSync(join(tmpdir(),"luvex-static-writes-"));
 try{
  const a=join(dir,"input.luau"),b=join(dir,"run.luau");
  const input=[
   'local t={}',
   't.__index=t', // Keep as separate statements, even with a fresh table.
   't.a=function() return 1 end',
   't["b"]=function() return 2 end',
   'function t.c() return 3 end',
   'print(debug.info(t.a,"n"),debug.info(t.b,"n"),debug.info(t.c,"n"))',
   'print(t.a(),t.b(),t.c(),t.__index==t)',
   '',
  ].join("\n");
  for(const opt of [0,1,2]){
   const flags=["-O"+opt,"-g2","--fflags=false"];
   writeFileSync(a,input);
   const out=decompile(execFileSync(compiler!,["--binary",...flags,a]),parseQueryOptions(new URLSearchParams()));
   if(!out.ok)throw Error(out.error);
   expect(out.validation).toEqual([]);
   expect(out.source).toMatch(/\.a = function/);
   if(opt===0)expect(out.source).toMatch(/\["b"\] = function/);
   const run=(s:string)=>{writeFileSync(b,s);return execFileSync(vm!,[...flags,b],{encoding:"utf8",timeout:5000});};
   expect(run(out.source)).toBe(run(input));
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
