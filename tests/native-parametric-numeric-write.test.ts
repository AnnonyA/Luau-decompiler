import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("restores a physical single numeric write, but not an opaque state cell or differently sourced update",()=>{
 const fixture=[
  'local total = 0',
  'local function add(by)',
  '    total += by',
  'end',
  'for i = 1, 4 do',
  '    add(i)',
  '    if total > 4 then total += 1 end',
  '    total += i',
  'end',
  'local dynamic = 0',
  'local function opaque(by)',
  '    dynamic += by',
  'end',
  'local mt = { __add = function(_, v) print("meta", v) return v end }',
  'if ... then dynamic = setmetatable({}, mt) end',
  'opaque(5)',
  'print(total, dynamic)',
  '',
 ].join("\n");
 const dir=mkdtempSync(join(tmpdir(),"luvex-parametric-numeric-write-")),file=join(dir,"run.luau");
 try{
  for(const debug of [1,2]){
   const flags=["-O2","-g"+debug,"--fflags=false"];
   const run=(s:string,extra:string[])=>{
    writeFileSync(file,s);return execFileSync(vm!,[...flags,file,"-a",...extra],{encoding:"utf8",timeout:5000});
   };
   writeFileSync(file,fixture);
   const bytes=execFileSync(compiler!,["--binary",...flags,file]),out=decompile(bytes,parseQueryOptions(new URLSearchParams()));
   if(!out.ok)throw Error(out.error);
   expect(out.validation).toEqual([]);
   expect(out.source.match(/\badd\(/g)).toHaveLength(2);
   expect(out.source.match(/\bopaque\(/g)).toHaveLength(1);
   for(const extra of [[],["op"]])expect(run(out.source,extra)).toBe(run(fixture,extra));
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
