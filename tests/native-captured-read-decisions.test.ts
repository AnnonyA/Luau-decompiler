import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;

it.skipIf(!compiler||!vm)("recomposes a captured conditional field read without changing the getter's caller",()=>{
 const dir=mkdtempSync(join(tmpdir(),"luvex-captured-read-")),file=join(dir,"run.luau");
 const subject=`local enabled=false
local box=setup("one")
local other=setup("two")
local function query()
    if enabled then
        return box.answer
    end
    return true
end
local function check(a,b)
    return a and b and query()
end
local function different(a,b)
    return a and b and (if enabled then other.answer else true)
end
local function toggle(x) enabled=x end
return check,different,toggle,query
`;
 try{for(const g of [1,2]){
  const flags=["-O2","-g"+g,"--fflags=false"];
  const run=(s:string)=>{
   writeFileSync(file,`local f=assert(loadstring(${JSON.stringify(s)},"source"))
setfenv(f,setmetatable({setup=function(label)
 return setmetatable({}, {__index=function(_,key)
  print("get",label,key,debug.info(2,"n"));return if label=="one" then nil else false
 end})
end},{__index=getfenv()}))
local check,different,toggle,query=f()
print("off",check(true,true))
toggle(true)
print("value",check(true,true),different(true,true))
print("short",check(false,true))
print("direct",query())`);
   return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
  };
  writeFileSync(file,subject);
  const out=decompile(execFileSync(compiler!,["--binary",...flags,file]),parseQueryOptions(new URLSearchParams()));
  if(!out.ok)throw Error(out.error);
  expect(out.validation).toEqual([]);
  const expected=run(subject);
  expect(run(out.source)).toBe(expected);
  expect(expected).toContain("get\tone\tanswer\tcheck");
  expect(expected).toContain("get\ttwo\tanswer\tdifferent");
  expect(out.source.match(/\bquery\(/g)?.length??0).toBe(2);
 }}finally{rmSync(dir,{recursive:true,force:true});}
});
