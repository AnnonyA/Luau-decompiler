import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("preserves real shared declaration scopes and fixed/open variadic arity",()=>{
 const fixture=[
  'local function pair(...) print("pair", select("#", ...)); return ... end',
  'local function tail(...)',
  '    local leading, second = ..., select(2, ...)',
  '    return leading, second, select(-1, ...)',
  'end',
  'local function fixed(...)',
  '    local count, a, b = select("#", ...), ...',
  '    return count, a, b, nil',
  'end',
  'local function packed(...)',
  '    local lead, x, y = ..., pair(...)',
  '    return lead, x, y, nil',
  'end',
  'local function separate(...)',
  '    local before = ...',
  '    local item, extra = pair(...)',
  '    return before, item, extra, nil',
  'end',
  'print("tail", tail(4, nil, 6, nil))',
  'print("fixed", fixed(nil, 8, 9))',
  'print("packed", packed(nil, 5, 7))',
  'print("separate", separate(nil, 5, 7))',
  '',
 ].join("\n");
 const dir=mkdtempSync(join(tmpdir(),"luvex-variadic-local-packets-")),file=join(dir,"run.luau");
 try{
  for(const opt of [0,1,2]){
   const flags=["-O"+opt,"-g2","--fflags=false"];
   const invoke=(s:string)=>{
    writeFileSync(file,s);return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
   };
   writeFileSync(file,fixture);
   const bytes=execFileSync(compiler!,["--binary",...flags,file]),out=decompile(bytes,parseQueryOptions(new URLSearchParams()));
   if(!out.ok)throw Error(out.error);
   expect(out.validation).toEqual([]);
   expect(out.source).toContain("local leading, second = ..., select(2, ...)");
   expect(out.source).toContain('local count, a, b = select("#", ...), ...');
   expect(out.source).toContain("local lead, x, y = ..., pair(...)");
   expect(out.source).not.toContain("local before, item, extra");
   expect(invoke(out.source)).toBe(invoke(fixture));
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
