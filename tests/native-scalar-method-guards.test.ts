import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("recovers scalar native method guards and one shared continuation, without dropping extra tuples elsewhere",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-scalar-method-guards-")),file=join(dir,"run.luau");
  const source=`local function encode(x)
    if x == "" then return "empty" end
    return (x:transform("x", "y"))
end
local function pick(record, entries)
    if record.parent ~= nil then
        for _, entry in entries do
            if entry.node == record then return entry.label end
        end
    end
    return encode(record.code)
end
local function different(record)
    local value=record.code
    if value=="" then return "empty" end
    return value:transform("x", "z")
end
return pick,different,encode
`;
  try{for(const g of [1,2]){
    const flags=["-O2","-g"+g,"--fflags=false"];
    const run=(code:string)=>{
      writeFileSync(file,`local pick, different = assert(loadstring(${JSON.stringify(code)},"subject"))()
local method=setmetatable({}, {__index=function(t,k)
    print("method lookup",k,debug.info(2,"n"))
    return function(self,a,b)
      print("method call", a,b,debug.info(2,"n"))
      return a..b,nil,9,nil
    end
end})
local object=setmetatable({}, {__index=function(t,k)
    print("field",k)
    if k=="parent" then return true end
    return method
end})
print("hit",pick(object,{{node=object,label="found"}}))
print("fallback",select("#",pick(object,{})),pick(object,{}))
print("independent",select("#",different(object)),different(object))
print("empty",pick({code=""},{}))`);
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    writeFileSync(file,source);
    const out=decompile(execFileSync(compiler!,["--binary",...flags,file]),parseQueryOptions(new URLSearchParams()));
    if(!out.ok)throw Error(out.error);
    expect(out.validation).toEqual([]);
    const before=run(source);
    expect(run(out.source)).toBe(before);
    expect(before).toContain("fallback\t1\txy");
    expect(before).toContain("independent\t4\txz\tnil\t9\tnil");
    expect(out.source.match(/encode\(\w+\.code\)/g)).toHaveLength(1);
    expect(out.source).toContain(':transform("x", "z")');
  }}finally{rmSync(dir,{recursive:true,force:true});}
});
