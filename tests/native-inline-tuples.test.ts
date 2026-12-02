import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
const code=`local compute = measure
local function pair(scale,x,y)
    return compute(x / scale) + 1, nil, compute(y / scale) + 1
end
local function run(scale,x,y)
    local a,b,c = pair(scale,x,y)
    return a,b,c
end
local function independent(scale,x,y)
    local a,b,c = compute(x / scale) + 1, nil, compute(y * scale) + 1
    return a,b,c
end
return run,independent,pair
`;
it.skipIf(!compiler||!vm)("reconstructs a fixed nested result tuple with its native effect order and nil lane",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-inline-tuples-")),file=join(dir,"run.luau");
  try{for(const o of [0,1,2])for(const g of [1,2]){
    const flags=["-O"+o,"-g"+g,"--fflags=false"];
    const run=(source:string)=>{
      writeFileSync(file,`local f=assert(loadstring(${JSON.stringify(source)},"subject"))
setfenv(f,setmetatable({measure=function(x) print("measure",x,debug.info(2,"n"));return x, "discard" end},{__index=getfenv()}))
local run,independent,pair=f()
for _,fn in {run,independent,pair} do
    local result=table.pack(fn(2,6,10))
    print("tuple",result.n,result[1],result[2],result[3])
end`);
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    writeFileSync(file,code);
    const out=decompile(execFileSync(compiler!,["--binary",...flags,file]),parseQueryOptions(new URLSearchParams()));
    if(!out.ok)throw Error(out.error);
    expect(out.validation).toEqual([]);
    const before=run(code);
    expect(run(out.source)).toBe(before);
    expect(before).toContain("tuple\t3\t4\tnil\t6");
    expect(before).toContain("tuple\t3\t4\tnil\t21");
    if(o===2&&g===2){
      expect(out.source).toContain("--!optimize 2");
      expect(out.source).toMatch(/local \w+, \w+, \w+ = pair\(scale, x, y\)/);
      expect(out.source.match(/= pair\(scale, x, y\)/g)).toHaveLength(1);
    }
    if(o===2&&g===1){
      const stripped=code.replaceAll(", nil, ",", ").replaceAll("a,b,c","a,c")
        .replace("return a,c",'print("staged",a,c)\n    return a,c');
      writeFileSync(file,stripped);
      const separate=decompile(execFileSync(compiler!,["--binary",...flags,file]),parseQueryOptions(new URLSearchParams()));
      if(!separate.ok)throw Error(separate.error);
      expect(separate.validation).toEqual([]);
      expect(separate.source).toContain("--!optimize 2");
      expect(separate.source.match(/local \w+, \w+ = pair\(\w+, \w+, \w+\)/g)).toHaveLength(1);
      expect(run(separate.source)).toBe(run(stripped));
      expect(run(stripped)).toContain("tuple\t2\t4\t6\tnil");
    }
  }}finally{rmSync(dir,{recursive:true,force:true});}
});

it.skipIf(!compiler||!vm)("recognizes a complete inline arithmetic tuple and preserves metamethod frames",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-inline-arithmetic-tuples-")),file=join(dir,"run.luau");
  const source=`local function duo(a,b,k)
    return (a + 1) * k, (b + 1) * k
end
local function run(a,b,k)
    local x,y = duo(a,b,k)
    print("staged",x,y)
    return x,y,nil
end
local function difference(a,b,k)
    local x,y = (a + 1) * k, (b - 1) * k
    print("other",x,y)
    return x,y,nil
end
return run,difference,duo
`;
  try{for(const g of [1,2]){
    const flags=["-O2","-g"+g,"--fflags=false"];
    const run=(code:string)=>{
      writeFileSync(file,`local r,d,p=assert(loadstring(${JSON.stringify(code)},"subject"))()
local mt={__add=function(x,k)print("add",x.v,k,debug.info(2,"n"));return x.v+k end,
 __sub=function(x,k)print("sub",x.v,k,debug.info(2,"n"));return x.v-k end}
local a,b=setmetatable({v=4},mt),setmetatable({v=7},mt)
local ra=table.pack(r(a,b,3)); print(ra.n,ra[1],ra[2],ra[3])
local rb=table.pack(d(a,b,3)); print(rb.n,rb[1],rb[2],rb[3])
print(p(a,b,2))`);
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    writeFileSync(file,source);
    const result=decompile(execFileSync(compiler!,["--binary",...flags,file]),parseQueryOptions(new URLSearchParams()));
    if(!result.ok)throw Error(result.error);
    expect(result.validation).toEqual([]);
    const before=run(source);
    expect(run(result.source)).toBe(before);
    expect(before).toContain("3\t15\t24\tnil");
    expect(before).toContain("3\t15\t18\tnil");
    expect(result.source).toContain("--!optimize 2");
    expect(result.source.match(/= duo\(\w+, \w+, \w+\)/g)).toHaveLength(1);
  }}finally{rmSync(dir,{recursive:true,force:true});}
});
