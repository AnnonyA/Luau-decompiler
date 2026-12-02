import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
const source=`local function member(xs, needle)
    if type(xs) == "table" then
        for _, value in xs do
            if value == needle then return true end
        end
    elseif type(xs) == "string" then
        return xs == needle
    end
    return false
end
local function run(a,b)
    if member(a,b) then return "hit" end
    return "miss"
end
local function different(a,b)
    if type(a) == "table" then
        for _,value in a do
            if value ~= b then return true end
        end
    elseif type(a) == "string" then
        return a ~= b
    end
    return false
end
return run,different,member
`;
it.skipIf(!compiler||!vm)("restores one original inline iterator query without duplicating or bypassing effects",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-inline-iterator-queries-")),file=join(dir,"run.luau");
  try{for(const o of [0,1,2])for(const g of [1,2]){
    const flags=["-O"+o,"-g"+g,"--fflags=false"];
    const run=(code:string)=>{
      writeFileSync(file,`local fn=assert(loadstring(${JSON.stringify(code)},"subject"))
local lookup,mismatch,member=fn()
local eq={__eq=function(a,b)print("eq",a.v,b.v, debug.info(2,"n"));return a.v==b.v end}
local function item(v)return setmetatable({v=v},eq)end
local mt={__iter=function(o)print("iter",debug.info(2,"n"));return next,o.items,nil end}
local parts=setmetatable({items={item(1),item(2),item(4)}},mt)
print(lookup(parts,item(2)),lookup(parts,item(8)),lookup("same","same"),lookup(123,123))
print("different",mismatch(parts,item(2)),mismatch("same","same"))
print("external",member(parts,item(1)))`);
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    writeFileSync(file,source);
    const out=decompile(execFileSync(compiler!,["--binary",...flags,file]),parseQueryOptions(new URLSearchParams()));
    if(!out.ok)throw Error(out.error);
    expect(out.validation).toEqual([]);
    const before=run(source);
    expect(run(out.source)).toBe(before);
    expect(before).toContain("hit\tmiss\thit\tmiss");
    expect(before).toContain("different\ttrue\tfalse");
    expect(before).toContain("external\ttrue");
    if(o===2){
      expect(out.source).toContain("--!optimize 2");
      expect(out.source.match(/(?:=|if(?: not)?) member\(\w+, \w+\)/g)).toHaveLength(1);
    }
  }}finally{rmSync(dir,{recursive:true,force:true});}
});

it.skipIf(!compiler||!vm)("moves only the two complete ordered native property arguments into the query",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-iterator-query-projections-")),file=join(dir,"run.luau");
  const projected=source.replace("member(a,b)", "member(a.items,b.needle)");
  try{for(const g of [1,2]){
    const flags=["-O2","-g"+g,"--fflags=false"];
    const run=(code:string)=>{
      writeFileSync(file,`local f=assert(loadstring(${JSON.stringify(code)},"source"))
local query=f()
local mt={__index=function(t,k)print("read",k);return t.storage[k] end}
local a=setmetatable({storage={items={1,2,4}}},mt)
local b=setmetatable({storage={needle=2}},mt)
print(query(a,b))`);
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    writeFileSync(file,projected);
    const result=decompile(execFileSync(compiler!,["--binary",...flags,file]),parseQueryOptions(new URLSearchParams()));
    if(!result.ok)throw Error(result.error);
    expect(result.validation).toEqual([]);
    const before=run(projected);
    expect(before).toBe("read\titems\nread\tneedle\nhit\n");
    expect(run(result.source)).toBe(before);
    expect(result.source).toMatch(/member\(\w+\.items, \w+\.needle\)/);
  }}finally{rmSync(dir,{recursive:true,force:true});}
});

it.skipIf(!compiler||!vm)("rebuilds the short-circuit decision without adding a property read",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-inline-iterator-decisions-")),file=join(dir,"run.luau");
  const input=source.slice(0,source.indexOf("local function run"))+`local function run(s, v)
    if s.kind ~= v.kind or s.key ~= nil and not member(s.key, v.key) then
        return "missing"
    end
    return "found"
end
return run,member
`;
  try{for(const g of [1,2]){
    const flags=["-O2","-g"+g,"--fflags=false"];
    const run=(code:string)=>{
      writeFileSync(file,`local f=assert(loadstring(${JSON.stringify(code)},"source"))
local query=f()
local mt={__index=function(t,k)print("read", t.label, k);return t.storage[k] end}
local function object(l,k,v)return setmetatable({label=l,storage={kind=k,key=v}},mt)end
print("match",query(object("a",1,{1,2}),object("b",1,2)))
print("bad kind",query(object("c",4,{1,2}),object("d",3,2)))
print("no field",query(object("e",1,nil),object("f",1,2)))`);
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    writeFileSync(file,input);
    const out=decompile(execFileSync(compiler!,["--binary",...flags,file]),parseQueryOptions(new URLSearchParams()));
    if(!out.ok)throw Error(out.error);
    expect(out.validation).toEqual([]);
    const before=run(input);
    expect(run(out.source)).toBe(before);
    expect(before).toBe("read\ta\tkind\nread\tb\tkind\nread\ta\tkey\nread\ta\tkey\nread\tb\tkey\nmatch\tfound\nread\tc\tkind\nread\td\tkind\nbad kind\tmissing\nread\te\tkind\nread\tf\tkind\nread\te\tkey\nno field\tfound\n");
    expect(out.source).toMatch(/\.kind ~= \w+\.kind or \w+\.key ~= nil and not member\(/);
  }}finally{rmSync(dir,{recursive:true,force:true});}
});

it.skipIf(!compiler||!vm)("recovers an enclosing scalar decision and refuses a different observation",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-enclosed-iterator-")),file=join(dir,"run.luau");
  const input=source.slice(0,source.indexOf("local function run"))+ `local function classify(s, v)
    if s.tag ~= v.tag or s.item ~= nil and not member(s.item, v.item) then
        return "absent"
    end
    return "present"
end
print(classify({tag=1,item={1,2}}, {tag=1,item=2}), classify({tag=1,item="a"}, {tag=1,item="b"}))
local function make(s, v)
    if s.tag ~= v.tag or s.item ~= nil and not member(s.item, v.other) then
        return "absent"
    end
    return "present"
end
return classify,make
`;
  try{for(const g of [1,2]){
    const flags=["-O2","-g"+g,"--fflags=false"];
    const run=(code:string)=>{
      writeFileSync(file,`local f=assert(loadstring(${JSON.stringify(code)},"source"))
local positive,control=f()
local mt={__index=function(t,k) print("read", t.label, k, debug.info(2,"n"));return t.data[k] end}
local a=setmetatable({label="a",data={tag=1,item={1,2}}},mt)
local b=setmetatable({label="b",data={tag=1,item=2,other=5}},mt)
print(positive(a,b),control(a,b))`);
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    writeFileSync(file,input);
    const out=decompile(execFileSync(compiler!,["--binary",...flags,file]),parseQueryOptions(new URLSearchParams()));
    if(!out.ok)throw Error(out.error);
    expect(out.validation).toEqual([]);
    const before=run(input);
    expect(run(out.source)).toBe(before);
    expect(before).toMatch(/^present\tabsent\n/);
    expect(before).toContain("read\tb\tother");
    expect(out.source).toMatch(/(?:=|\() classify\(\w+, \w+\)/);
    expect(out.source).toMatch(/member\(\w+\.item, \w+\.other\)/);
  }}finally{rmSync(dir,{recursive:true,force:true});}
});

it.skipIf(!compiler||!vm)("reconstructs a nullable iterator query without turning a genuine zero return into one nil",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-nullable-query-")),file=join(dir,"run.luau");
  const input=source.replace('        return xs == needle\n','        if blocked then return end\n        return xs == needle\n');
  try{for(const g of [1,2]){
    const flags=["-O2","-g"+g,"--fflags=false"];
    const run=(code:string)=>{
      writeFileSync(file,`local f=assert(loadstring(${JSON.stringify(code)},"source"))
local flag=true
setfenv(f,setmetatable({}, {__index=function(_,key)
 if key=="blocked" then print("flag",flag,debug.info(2,"n"));return flag end
 return getfenv()[key]
end}))
local result,other,member=f()
print("blocked",result("a","a"),select("#",member("a","a")))
flag=false
print("allowed",result("a","a"),select("#",member("a","a")))
print("iterator",result({1,2},2),result({1,2},3))
print("control",other("same","same"))`);
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    const decomp=(code:string)=>{
      writeFileSync(file,code);
      const out=decompile(execFileSync(compiler!,["--binary",...flags,file]),parseQueryOptions(new URLSearchParams()));
      if(!out.ok)throw Error(out.error);
      expect(out.validation).toEqual([]);
      return out.source;
    };
    const yes=decomp(input),want=run(input);
    expect(run(yes)).toBe(want);
    expect(want).toContain("blocked\tmiss\t0");
    expect(want).toContain("allowed\thit\t1");
    expect(yes).toMatch(/(?:if|=) member\(\w+, \w+\)/);
    const different=input.replace('if blocked then return end','if blocked then return nil end'),no=decomp(different);
    expect(run(no)).toBe(run(different));
    expect(run(different)).toContain("blocked\tmiss\t1");
  }}finally{rmSync(dir,{recursive:true,force:true});}
});
