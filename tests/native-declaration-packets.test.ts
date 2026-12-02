import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("recovers fixed call result packets without combining a separate same-line declaration",()=>{
 const dir=mkdtempSync(join(tmpdir(),"luvex-call-packets-"));
 try{
  const a=join(dir,"input.luau"),b=join(dir,"run.luau");
  const host=[
   'function fetch(n)',
   '  print("first",n)',
   '  fetch=function(m) print("later",m); return m==2 and 20 or nil,nil,99 end',
   '  return 10,nil,98',
   'end','',
  ].join("\n");
  for(const opt of [0,1,2])for(const pack of [true,false]){
   const flags=["-O"+opt,"-g1","--fflags=false"];
   const source=(pack?"local a,b,c=fetch(1),fetch(2),fetch(3)":"local a=fetch(1);local b=fetch(2);local c=fetch(3)")+
      '\nprint(a,b,c)\nprint(select("#",c,b,a),c,b,a)\n';
   writeFileSync(a,source);
   const out=decompile(execFileSync(compiler!,["--binary",...flags,a]),parseQueryOptions(new URLSearchParams()));
   if(!out.ok)throw Error(out.error);
   expect(out.validation).toEqual([]);
   expect(/local \w+, \w+, \w+ = fetch\(1\), fetch\(2\), fetch\(3\)/.test(out.source),out.source).toBe(pack);
   const run=(s:string)=>{writeFileSync(b,host+s); return execFileSync(vm!,[...flags,b],{encoding:"utf8",timeout:5000});};
   expect(run(out.source)).toBe(run(source));
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
