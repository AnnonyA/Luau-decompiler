import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("retains an actual native false arm without fabricating optimized-away code",()=>{
 const input=[
  'if false and ... then',
  '    for k = nil, nil do',
  '        error("ran the unreachable body: " .. tostring(k))',
  '        return',
  '    end',
  'end',
  'if ... then print("present") else print("absent") end',
  '',
 ].join("\n");
 const alternate=[
  'if not true and ... then',
  '    print("unreachable alternate")',
  'elseif ... then',
  '    print("value present", ...)',
  'else',
  '    print("value absent")',
  'end',
  'if false then print("unreachable inline") else print("inline live") end',
  '',
 ].join("\n");
 const speculative=[
  'if false and ... then',
  '    local function reserved() return "not retained without an exact allocation" end',
  '    print(reserved())',
  'end',
  'print("live")',
  '',
 ].join("\n");
 const dir=mkdtempSync(join(tmpdir(),"luvex-explicit-dead-")),file=join(dir,"run.luau");
 try{
  for(const opt of [0,1,2])for(const debug of [1,2]){
   const flags=["-O"+opt,"-g"+debug,"--fflags=false"];
   const compile=(source:string)=>{
    writeFileSync(file,source);return execFileSync(compiler!,["--binary",...flags,file]);
   };
   const run=(source:string,args:string[])=>{
    writeFileSync(file,source);
    return execFileSync(vm!,[...flags,file,...(args.length?["-a",...args]:[])],{encoding:"utf8",timeout:5000});
   };
   const result=decompile(compile(input),parseQueryOptions(new URLSearchParams()));
   if(!result.ok)throw Error(result.error);
   expect(result.validation).toEqual([]);
   if(opt===0){
    expect(result.source).toContain("false and ...");
    expect(result.source).toContain("ran the unreachable body");
   }else expect(result.source).not.toContain("ran the unreachable body");
   for(const args of [[],["signal"]])expect(run(result.source,args)).toBe(run(input,args));
   const restored=decompile(compile(alternate),parseQueryOptions(new URLSearchParams()));
   if(!restored.ok)throw Error(restored.error);
   if(opt===0)expect(restored.source).toContain("unreachable alternate");
   else expect(restored.source).not.toContain("unreachable alternate");
   for(const args of [[],["signal","tail"]])expect(run(restored.source,args)).toBe(run(alternate,args));
   const declined=decompile(compile(speculative),parseQueryOptions(new URLSearchParams()));
   if(!declined.ok)throw Error(declined.error);
   expect(declined.source).not.toContain("not retained without an exact allocation");
   expect(run(declined.source,[])).toBe(run(speculative,[]));
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
