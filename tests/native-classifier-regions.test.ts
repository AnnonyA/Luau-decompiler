import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
const fixture=`--!optimize 2
local function classify(a, b)
    if a < b then return "low" end
    if a == b then return "same" end
    if b < a then return "high" end
    return "unknown"
end
local limit = threshold()
for i, value in inputs() do
    observe(i, classify(value, limit))
end
`;
it.skipIf(!compiler||!vm)("matches comparison-only native decision packets and preserves their ordered metamethod frames",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-classifier-")),file=join(dir,"run.luau");
  try{for(const debug of [1,2]){
    const flags=["-O2","-g"+debug,"--fflags=false"];
    const compile=(s:string)=>{writeFileSync(file,s);return execFileSync(compiler!,["--binary",...flags,file],{timeout:5000});};
    const run=(s:string)=>{
      writeFileSync(file,[
        'local target=assert(loadstring('+JSON.stringify(s)+', "subject"))',
        'local meta={__lt=function(a,b) print("lt",a.n,b.n,debug.info(2,"n")); return a.n<b.n end,',
        ' __eq=function(a,b) print("eq",a.n,b.n,debug.info(2,"n")); return a.n==b.n end}',
        'local function value(n) return setmetatable({n=n},meta) end',
        'setfenv(target,setmetatable({threshold=function()return value(2)end,',
        ' inputs=function()local i=0; return function() i+=1; if i<=3 then return i,value(i) end end end,',
        ' observe=function(...) print(select("#",...), ...) end},{__index=getfenv()})); target()',
      ].join("\n"));
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    const yes=decompile(compile(fixture),parseQueryOptions(new URLSearchParams()));
    if(!yes.ok)throw Error(yes.error);
    expect(yes.validation).toEqual([]);
    expect(yes.source.match(/\bclassify\(/g)).toHaveLength(2);
    expect(run(yes.source)).toBe(run(fixture));
    const ctrl=fixture.replace('classify(value, limit)',
      'if limit < value then "swapped" elseif value == limit then "same" else "unknown"');
    const no=decompile(compile(ctrl),parseQueryOptions(new URLSearchParams()));
    if(!no.ok)throw Error(no.error);
    expect(no.source.match(/\bclassify\(/g)).toHaveLength(1);
    expect(run(no.source)).toBe(run(ctrl));
  }}finally{rmSync(dir,{recursive:true,force:true});}
});

it.skipIf(!compiler||!vm)("restores ordered native scalar comparisons assigned to a local instead of a call argument",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-scalar-comparison-")),file=join(dir,"run.luau");
  const source=`local function rank(a, b)
    if a < b then return "first" end
    if a == b then return "equal" end
    return "later"
end
local result
for i,a,b in inputs() do
    result = rank(a,b)
    observe(i,result)
end
return rank
`;
  try{for(const g of [1,2]){
    const flags=["-O2","-g"+g,"--fflags=false"];
    const run=(s:string)=>{
      writeFileSync(file,`local f=assert(loadstring(${JSON.stringify(s)},"source"))
local mt={__lt=function(a,b)print("lt",a.n,b.n,debug.info(2,"n"));return a.n<b.n end,
 __eq=function(a,b)print("eq",a.n,b.n,debug.info(2,"n"));return a.n==b.n end}
local function v(n)return setmetatable({n=n},mt)end
setfenv(f,setmetatable({inputs=function()local i=-1; return function() i+=1; if i<=2 then return i,v(i),v(1) end end end,
 observe=function(...)print("observe",...)end},{__index=getfenv()}))
local rank=f()
print(rank(v(0),v(1)),rank(v(1),v(1)),rank(v(2),v(1)))`);
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    const compile=(x:string)=>{writeFileSync(file,x);return execFileSync(compiler!,["--binary",...flags,file]);};
    const x=decompile(compile(source),parseQueryOptions(new URLSearchParams()));
    if(!x.ok)throw Error(x.error);
    expect(x.validation).toEqual([]);
    expect(run(x.source)).toBe(run(source));
    expect(x.source).toMatch(/= rank\(\w+, \w+\)/);
    const control=source.replace('result = rank(a,b)','result = if b < a then "first" elseif a == b then "equal" else "later"');
    const y=decompile(compile(control),parseQueryOptions(new URLSearchParams()));
    if(!y.ok)throw Error(y.error);
    expect(run(y.source)).toBe(run(control));
    expect(y.source).not.toMatch(/= rank\(\w+, \w+\)/);
  }}finally{rmSync(dir,{recursive:true,force:true});}
});
