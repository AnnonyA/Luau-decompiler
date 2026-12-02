import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("recovers a native empty table and scalar declaration without merging distinct lines",()=>{
 const fixture=[
  'local list, n = {}, 0',
  'while n < 3 do',
  '    n += 1',
  '    local c = n * 10',
  '    if n == 2 then continue end',
  '    list[n] = function() c += 1 return c, n end',
  'end',
  'local distinct = {}',
  'local m = 0',
  'while m < 2 do',
  '    m += 1',
  '    local c = m * 20',
  '    distinct[m] = function() c += 1 return c, m end',
  'end',
  'print(list[1](), list[1](), list[3](), distinct[1](), distinct[2](), distinct[1](), n, m)',
  '',
 ].join("\n");
 const dir=mkdtempSync(join(tmpdir(),"luvex-empty-table-declarations-")),file=join(dir,"run.luau");
 try{
  for(const opt of [0,1,2])for(const debug of [1,2]){
   const flags=["-O"+opt,"-g"+debug,"--fflags=false"];
   const compile=(source:string)=>{
    writeFileSync(file,source);return execFileSync(compiler!,["--binary",...flags,file]);
   };
   const run=(source:string)=>{
    writeFileSync(file,source);return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
   };
   const result=decompile(compile(fixture),parseQueryOptions(new URLSearchParams()));
   if(!result.ok)throw Error(result.error);
   expect(result.validation).toEqual([]);
   expect(result.source).toMatch(/local \w+, \w+(?:: number)? = \{\}, 0/);
   expect(result.source.match(/local \w+, \w+(?:: number)? = \{\}, 0/g)).toHaveLength(1);
   expect(run(result.source)).toBe(run(fixture));
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
