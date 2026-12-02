import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("reconstructs a proved MOVE permutation without swapping distinct or captured cells",()=>{
 const fixture=[
  'local a, b, c = 1, false, nil',
  'a, b, c = c, a, b',
  'print("rotate", a, b, c)',
  'local x, y, z = nil, 3, false',
  'local y2 = x',
  'local z2 = y',
  'local x2 = z',
  'print("copies", x, y, z, x2, y2, z2)',
  'local held, other = 5, nil',
  'local function observe() return held, other, nil end',
  'local function replace() held, other = other, held end',
  'print("before", observe())',
  'replace()',
  'print("after", observe())',
  '',
 ].join("\n");
 const dir=mkdtempSync(join(tmpdir(),"luvex-native-permutations-")),file=join(dir,"run.luau");
 try{
  for(const opt of [0,1,2]){
   const flags=["-O"+opt,"-g2","--fflags=false"];
   const compile=(source:string)=>{
    writeFileSync(file,source);return execFileSync(compiler!,["--binary",...flags,file]);
   };
   const run=(source:string)=>{
    writeFileSync(file,source);return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
   };
   const out=decompile(compile(fixture),parseQueryOptions(new URLSearchParams()));
   if(!out.ok)throw Error(out.error);
   expect(out.validation).toEqual([]);
   expect(out.source).toMatch(/^a, b, c = c, a, b$/m);
   expect(out.source).not.toMatch(/^x, y, z =/m);
   expect(run(out.source)).toBe(run(fixture));
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
