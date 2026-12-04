import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
const read=(f:string)=>readFileSync(new URL("./fixtures/native-initialized-array-names/"+f,import.meta.url));
const cases=["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"].map(p=>({p,variant:"arrays"}));
cases.push({p:"O2g2",variant:"unshadowed"});
it.each(cases)("uses native SETLIST scope without changing lookup, escapes or shadows ($p $variant)",({p,variant})=>{
  const file=(variant==="arrays"?"":variant+"-")+p+".luauc",bytes=read(file);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    read("sha256.txt").toString().split("\n").find(l=>l.endsWith("  "+file))?.split(" ")[0]);
  const out=decompile(bytes,{opcodeEncoding:"official"});
  if(!out.ok)throw Error(out.error);
  expect(out.validation).toEqual([]);
  if(p==="O2g2"&&variant==="arrays"){
    // O2 inlined choose into a scope with a different DEFAULT_ANCESTORS.
    // Renaming either captured use across that live shadow is not hygienic.
    expect(out.source).not.toMatch(/local DEFAULT_ANCESTORS = \{/);
    expect(out.source).toContain("local DEFAULT_ANCESTORS = config2.Spare");
  }else if(p.endsWith("g2")){
    expect(out.source).toMatch(/local DEFAULT_ANCESTORS = \{ [^\n]+/);
    expect(out.source).toMatch(/local function choose\(config\)/);
  }
  expect(out.source).toMatch(/observe\(\w+\)\s+\w+\[1\] = /);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-init-array-names-"));
  try{
    const path=join(dir,"probe.luau");
    const run=(src:string)=>{
      writeFileSync(path,`
local calls,observed={},nil
local workspaceObject,players = {}, {}
local env=setmetatable({
    workspace=workspaceObject,
    game={GetService=function(_,name)
        table.insert(calls,name)
        return players,nil,"tail"
    end},
    observe=function(record)
        assert(next(record)==nil)
        observed=record
        table.insert(calls,"observe")
    end,
},{__index=getfenv()})
local choose, live, shadow=setfenv(assert(loadstring(${JSON.stringify(src)})),env)()
local data=choose({})
assert(data[1]==workspaceObject and data[2]==players and data[3]==nil and data[4]=="tail")
assert(choose({})==data and choose({Ancestors=false})==data and shadow({})==data)
local copy=live(123)
assert(copy==observed and copy[1]==123)
assert(shadow({Spare=copy})==copy and choose({Ancestors=copy})==copy)
print(table.concat(calls,","),copy[1],data[4])
`);
      return execFileSync(vm,["-O"+p[1],path],{encoding:"utf8",timeout:5000});
    };
    expect(run(out.source)).toBe(run(read(variant+".luau").toString()));
  }finally{rmSync(dir,{force:true,recursive:true});}
});

it.each(["O0g1","O0g2"])("groups fixed SETLIST packets before adopting the proved name (%s)",p=>{
  const file="batched-"+p+".luauc",bytes=read(file);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    read("sha256.txt").toString().split("\n").find(l=>l.endsWith("  "+file))?.split(" ")[0]);
  const out=decompile(bytes,{opcodeEncoding:"official"});
  if(!out.ok)throw Error(out.error);
  expect(out.validation).toEqual([]);
  if(p==="O0g2") {
    expect(out.source).toMatch(/local nums = \{\n/);
    expect(out.source).toContain("ipairs(nums)");
    expect(out.source).toMatch(/local nums = \{ "second table", 77 \}/);
  } else {
    expect(out.source).not.toMatch(/\bnums\b/);
  }
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-batched-array-names-"));
  try {
    const path=join(dir,"probe.luau");
    const run=(src:string)=>{
      writeFileSync(path,src);
      return execFileSync(vm,["-O0",path],{encoding:"utf8",timeout:5000});
    };
    expect(run(out.source)).toBe(run(read("batched.luau").toString()));
  }finally{rmSync(dir,{force:true,recursive:true});}
});

it.each(["O0g1","O0g2"])("retains proved source arrays used once by generic loops (%s)",p=>{
  const file="iterator-input-"+p+".luauc",bytes=read(file);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    read("sha256.txt").toString().split("\n").find(l=>l.endsWith("  "+file))?.split(" ")[0]);
  const out=decompile(bytes,{opcodeEncoding:"official"});
  if(!out.ok)throw Error(out.error);
  expect(out.validation).toEqual([]);
  if(p==="O0g2") {
    expect(out.source).toContain('local list = { "a", "b", "c", "d", "e" }');
    expect(out.source).toContain("for i, v in everyOther, list, -1 do");
    expect(out.source).toContain("local sorted = { 10, 20, 30 }");
    expect(out.source).toContain("for i, v in next, sorted do");
  } else {
    expect(out.source).not.toMatch(/\bsorted\b/);
  }
  expect(out.source).toMatch(/in ipairs\(\{ 40, 50 \}\) do/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-array-iterator-input-"));
  try {
    const path=join(dir,"probe.luau");
    const run=(src:string)=>{
      writeFileSync(path,src);
      return execFileSync(vm,["-O0",path],{encoding:"utf8",timeout:5000});
    };
    expect(run(out.source)).toBe(run(read("iterator-input.luau").toString()));
  }finally{rmSync(dir,{force:true,recursive:true});}
});
