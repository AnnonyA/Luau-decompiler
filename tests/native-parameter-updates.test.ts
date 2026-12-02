import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("recovers a physical parameter write, not a copy that leaves the old formal live",()=>{
 const fixture=[
  'local function step(t, i)',
  '    i += 1',
  '    if t[i] then return i, t[i], nil end',
  '    return nil',
  'end',
  'local function snapshot(t, i)',
  '    local nextI = i + 1',
  '    if t[nextI] then return i, nextI, t[nextI], nil end',
  '    return i',
  'end',
  'local function observed(x)',
  '    x += 1',
  '    if x then return x, x, nil end',
  '    return nil',
  'end',
  'local mt = { __add = function(_, v) print("add", v); return 5 end }',
  'local t = {8, 7}',
  'print("step", select("#", step(t, 0)), step(t, 0))',
  'print("snapshot", snapshot(t, 0), select("#", snapshot(t, 0)))',
  'print("observed", observed(setmetatable({}, mt)))',
  '',
 ].join("\n");
 const dir=mkdtempSync(join(tmpdir(),"luvex-parameter-updates-")),file=join(dir,"run.luau");
 try{
  for(const opt of [0,1,2]){
   const flags=["-O"+opt,"-g1","--fflags=false"];
   const compile=(source:string)=>{
    writeFileSync(file,source);return execFileSync(compiler!,["--binary",...flags,file]);
   };
   const run=(source:string)=>{
    writeFileSync(file,source);return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
   };
   const result=decompile(compile(fixture),parseQueryOptions(new URLSearchParams()));
   if(!result.ok)throw Error(result.error);
   expect(result.validation).toEqual([]);
   expect(result.source).toMatch(/(?:local )?function step\(\w+, (\w+)(?:: number)?\)\s+\1 \+= 1/);
   expect(result.source).toMatch(/(?:local )?function snapshot\(\w+, (\w+)(?:: number)?\)\s+local \w+ = \1 \+ 1/);
   expect(result.source).toMatch(/(?:local )?function observed\((\w+)(?:: number)?\)\s+\1 \+= 1/);
   expect(run(result.source)).toBe(run(fixture));
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
