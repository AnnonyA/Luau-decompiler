import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
import {normalizeControlFlow} from "../src/decode/NormalizeControlFlow.js";
import {printLuau} from "../src/print/LuauPrinter.js";
import {nativeFixedBuiltinTails} from "../src/print/NativeFixedTails.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("drops an O2 native builtin result fence only with identical fixed fallback arity",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-fixed-builtin-tail-")),path=join(dir,"run.luau");
  try{for(const g of [1,2]){
    const flags=["-O2","-g"+g,"--fflags=false"];
    const run=(source:string)=>{
      writeFileSync(path,`local f=assert(loadstring(${JSON.stringify(source)}, "subject"))
setfenv(f,setmetatable({host=function() print("arg");return {} end,
 rawget=function(t,k) print("fallback",k);return nil,"sentinel",nil end},{__index=getfenv()}))
local p=table.pack(f())
print(p.n,table.unpack(p,1,p.n))
`);
      return execFileSync(vm!,[...flags,path],{encoding:"utf8",timeout:5000});
    };
    const source='return 8, rawget(host(), "x")\n';
    writeFileSync(path,source);
    let result=decompile(execFileSync(compiler!,["--binary",...flags,path]),parseQueryOptions(new URLSearchParams()));
    if(!result.ok)throw Error(result.error);
    const fixed=nativeFixedBuiltinTails(result.ast,normalizeControlFlow(result.module));
    expect(fixed.size).toBe(1);
    const old=printLuau(result.ast,{});
    const optimized="--!optimize 2\n"+printLuau(result.ast,{nativeFixedBuiltinTails:fixed});
    expect(old).toMatch(/return 8, \(rawget\(/);
    expect(optimized).toMatch(/return 8, rawget\(/);
    expect(run(optimized)).toBe(run(source));
    expect(run(source)).toBe("arg\nfallback\tx\n2\t8\tnil\n");
    const negative='return 8, (math.modf(hostNumber()))\n';
    writeFileSync(path,negative);
    result=decompile(execFileSync(compiler!,["--binary",...flags,path]),parseQueryOptions(new URLSearchParams()));
    if(!result.ok)throw Error(result.error);
    const wide=nativeFixedBuiltinTails(result.ast,normalizeControlFlow(result.module));
    expect(wide.size).toBe(0);
    expect(printLuau(result.ast,{nativeFixedBuiltinTails:wide})).toMatch(/return 8, \(math.modf\(/);
  }}finally{rmSync(dir,{recursive:true,force:true});}
});
