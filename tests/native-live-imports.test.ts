import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("retains cached imports and later native member reads as distinct operations",()=>{
  const d=mkdtempSync(join(tmpdir(),"luvex-live-imports-"));
  try{
    const a=join(d,"input.luau"),b=join(d,"output.luau");
    const source=[
      'local cached = string.rep',
      'local function read() return cached, string["rep"] end',
      'local function localMember(t) return t.rep end',
      'check(read,localMember)',
      '',
    ].join("\n");
    const host=[
      'function check(read, member)',
      ' local shadow = {};for k,v in string do shadow[k]=v end',
      ' setmetatable(shadow,{__index=function(_,k) print("lookup",k); return function() return "live" end end})',
      ' shadow.rep=nil',
      ' local a,b=read();print(a("a",2), b("b",2),member({rep=11}))',
      ' local env=getfenv(read);setfenv(read,setmetatable({string=shadow},{__index=env}))',
      ' a,b=read();print(a("a",2),b("b",2),member({rep=12}))',
      'end','',
    ].join("\n");
    for(const opt of [1,2]){
      const flags=["-O"+opt,"-g2","--fflags=false"];
      writeFileSync(a,source);
      const out=decompile(execFileSync(compiler!,["--binary",...flags,a]),parseQueryOptions(new URLSearchParams()));
      if(!out.ok)throw Error(out.error);
      expect(out.validation).toEqual([]);
      expect(out.source).toContain('string["rep"]');
      expect(out.source).toContain('string.rep');
      expect(out.source).toMatch(/return \w+\.rep/);
      const run=(text:string)=>{
        writeFileSync(b,host+text);
        return execFileSync(vm!,[...flags,b],{encoding:"utf8",timeout:5000});
      };
      expect(run(out.source)).toBe(run(source));
    }
  }finally{rmSync(d,{recursive:true,force:true});}
});
