import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("renders physical ordered updates, preserving each metamethod and declining same-line guesses",()=>{
 const d=mkdtempSync(join(tmpdir(),"luvex-physical-lines-"));
 try{
  const a=join(d,"original.luau"),b=join(d,"run.luau");
  const host=[
   'local hash,count=0,0',
   'local mt={}',
   'local function box(n) return setmetatable({n=n},mt) end',
   'mt.__mul=function(a,b) count+=1;hash=(hash*17+b)%971;return box(a.n*b) end',
   'mt.__mod=function(a,b) count+=1;hash=(hash*23+b)%971;return box(a.n%b) end',
   'function drive(f) print(f(7),f(-7));print(f(box(5)).n,count,hash) end',
   '',
  ].join("\n");
  for(const opt of [0,1,2])for(const separate of [true,false]){
   const flags=["-O"+opt,"-g2","--fflags=false"];
   const program="local function work(x)\n"+Array.from({length:600},(_,i)=>"x=x*"+(3+i%5)+"%1000003").join(separate?"\n":";")+
      "\nreturn x\nend\ndrive(work)\n";
   writeFileSync(a,program);
   const out=decompile(execFileSync(compiler!,["--binary",...flags,a]),parseQueryOptions(new URLSearchParams()));
   if(!out.ok)throw Error(out.error);
   expect(out.validation).toEqual([]);
   expect(out.source.split("\n").length>500).toBe(separate);
   const run=(s:string)=>{writeFileSync(b,host+s);return execFileSync(vm!,[...flags,b],{encoding:"utf8",timeout:7000});};
   const expected=run(program);
   expect(expected).toContain("\t1200\t");
   expect(run(out.source)).toBe(expected);
  }
 }finally{rmSync(d,{recursive:true,force:true});}
});
