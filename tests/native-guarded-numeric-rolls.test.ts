import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;

it.skipIf(!compiler||!vm)("reassembles the same guarded arithmetic copies without losing the final native test",()=>{
 const dir=mkdtempSync(join(tmpdir(),"luvex-guarded-unrolls-")),file=join(dir,"test.luau");
 const source=`local function run(start)
    local n = start
    for i=1,3 do
        if i%2==0 then n += i else n -= -2 end
        if n > 10 then break end
    end
    return n
end
return run
`;
 try{for(const g of [1,2]){
  const flags=["-O2","-g"+g,"--fflags=false"];
  const run=(text:string)=>{
   writeFileSync(file,`local chunk=assert(loadstring(${JSON.stringify(text)},"subject"))
setfenv(chunk,setmetatable({note=function(n)print("note",n)end},{__index=getfenv()}))
local f=chunk()
local counter=setmetatable({}, {__sub=function(a,b)print("sub",b,debug.info(2,"n"));return 6 end})
print("warm",f(2),f(8),f(9),f(11))
local n=f(0/0);print("nan",n~=n)
print("hook",f(counter))`);
   return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
  };
  const issue=(text:string)=>{
   writeFileSync(file,text);
   const out=decompile(execFileSync(compiler!,["--binary",...flags,file]),parseQueryOptions(new URLSearchParams()));
   if(!out.ok)throw Error(out.error);
   expect(out.validation).toEqual([]);return out.source;
  };
  const expected=run(source),recovered=issue(source);
  expect(run(recovered)).toBe(expected);
  expect(expected).toContain("warm\t8\t12\t11\t13");
  expect(expected).toContain("nan\ttrue");
  expect(expected).toContain("sub\t-2");
  expect(recovered).toMatch(/for \w+ = 1, 3 do/);
  const different=source.replace("if n > 10 then break end","if n > 10 then break end\n        if i==2 then note(n) end");
  const negative=issue(different);
  expect(negative).toContain("note(");
  expect(run(negative)).toBe(run(different));
 }}finally{rmSync(dir,{recursive:true,force:true});}
});

it.skipIf(!compiler||!vm)("restores the exact native update helper within a reassembled loop",()=>{
 const dir=mkdtempSync(join(tmpdir(),"luvex-rolled-helper-")),file=join(dir,"test.luau");
 const input=`local balance=0
local function bump(delta)
    balance += delta
    return balance
end
for i=1,3 do
    if i%2==0 then bump(i) else balance -= -2 end
    if balance > 1000000 then break end
end
observe(balance,bump(4))
return balance
`;
 try{for(const g of [1,2]){
  const flags=["-O2","-g"+g,"--fflags=false"];
  const run=(src:string)=>{
   writeFileSync(file,`local p=assert(loadstring(${JSON.stringify(src)},"subject"))
setfenv(p,setmetatable({observe=function(...)print(select("#",...), ...)end},{__index=getfenv()}))
print("balance",p())`);
   return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
  };
  writeFileSync(file,input);
  const out=decompile(execFileSync(compiler!,["--binary",...flags,file]),parseQueryOptions(new URLSearchParams()));
  if(!out.ok)throw Error(out.error);
  expect(out.validation).toEqual([]);
  const before=run(input);
  expect(run(out.source)).toBe(before);
  expect(before).toBe("2\t6\t10\nbalance\t10\n");
  expect(out.source).toMatch(/if \w+ % 2 == 0 then\n\s+bump\(\w+\)/);
 }}finally{rmSync(dir,{recursive:true,force:true});}
});
