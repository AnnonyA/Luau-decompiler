import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("recovers an actual native loop with fresh captures, not unrelated literals",()=>{
 const dir=mkdtempSync(join(tmpdir(),"luvex-array-cells-"));
 try{
  const a=join(dir,"input.luau"),b=join(dir,"run.luau");
  const host=[
   'function check(f)',
   ' print(f[1]==f[2],f[1](2),f[1](3),f[2](7),f[3](8))',
   ' local box=setmetatable({}, {__add=function(a,b) print("add",a); return a*5 end})',
   ' print(f[3](box),f[3](1),f[1](0))',
   'end','',
  ].join("\n");
  const positive=['local f={}','for i=1,3 do',' local n=i*-2',
    ' f[i]=function(x) n+=x; return i+n end','end','check(f)',''].join("\n");
  const independent=['local f={}',...Array.from({length:3},(_,i)=>[
   'local n'+i+'='+(-2*(i+1)),
   'f['+(i+1)+']=function(x) n'+i+'+=x; return '+(i+1)+'+n'+i+' end',
  ]).flat(),'check(f)',''].join("\n");
  for(const debug of [1,2])for(const source of [positive,positive.replace("i*-2","i*0.5"),independent]){
   const flags=["-O2","-g"+debug,"--fflags=false"];
   writeFileSync(a,source);
   const out=decompile(execFileSync(compiler!,["--binary",...flags,a]),parseQueryOptions(new URLSearchParams()));
   if(!out.ok)throw Error(out.error);
   expect(out.validation).toEqual([]);
   expect(/for \w+ = 1, 3 do/.test(out.source),out.source).toBe(source!==independent);
   const run=(text:string)=>{
    writeFileSync(b,host+text);
    return execFileSync(vm!,[...flags,b],{encoding:"utf8",timeout:5000});
   };
   expect(run(out.source)).toBe(run(source));
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
