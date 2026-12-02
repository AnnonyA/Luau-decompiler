import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;

it.skipIf(!compiler||!vm)("recomposes a specialized lookup with fixed scalar exits and original metamethod order",()=>{
 const dir=mkdtempSync(join(tmpdir(),"luvex-native-lookup-")),file=join(dir,"sample.luau");
 const source=`local function fetch(table, key)
    local entry = table[key]
    return if entry then entry .. "!" else "missing"
end
local object = create()
emit(fetch(object, "alpha"), fetch(object, "beta"), fetch(object, 7))
local ctrl = object.alpha
emit(if ctrl then ctrl .. "?" else "missing")
return fetch
`;
 try{for(const g of [1,2]){
  const flags=["-O2","-g"+g,"--fflags=false"];
  const run=(code:string)=>{
   writeFileSync(file,`local f = assert(loadstring(${JSON.stringify(code)},"subject"))
local item=setmetatable({}, {__concat=function(left,right)
 print("concat",right,debug.info(2,"n")); return "alpha"..right
end})
local table=setmetatable({}, {__index=function(_,key)
 print("lookup",key,debug.info(2,"n"))
 if key=="alpha" then return item end
 if key==7 then return 0 end
 return false
end})
setfenv(f,setmetatable({create=function() return table end,
 emit=function(...) print("emit",select("#",...), ...) end},{__index=getfenv()}))
f()`);
   return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
  };
  writeFileSync(file,source);
  const out=decompile(execFileSync(compiler!,["--binary",...flags,file]),parseQueryOptions(new URLSearchParams()));
  if(!out.ok)throw Error(out.error);
  expect(out.validation).toEqual([]);
  const before=run(source);
  expect(run(out.source)).toBe(before);
  expect(before).toContain("emit\t3\talpha!\tmissing\t0!");
  expect(before).toContain("emit\t1\talpha?");
  expect(out.source.match(/fetch\(\w+, (?:"(?:alpha|beta)"|7)\)/g)?.length??0).toBeGreaterThanOrEqual(2);
  expect(out.source).toContain(' .. "?"');
 }}finally{rmSync(dir,{recursive:true,force:true});}
});
