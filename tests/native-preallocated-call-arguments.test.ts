import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-preallocated-call-arguments/"+name,import.meta.url));
it("pins the physical table allocations and respectively inline controls",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,name]=row.split("  ");
    expect(createHash("sha256").update(read(name!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("reconstructs only tables allocated before native call setup in %s",profile=>{
  const result=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!result.ok)throw new Error(result.error);
  expect(result.validation).toEqual([]);
  const [positive,rest]=result.source.split("local function keyed");
  const [dictionary,negative]=rest!.split("local function inline");
  if(profile.endsWith("g1")){
    expect(positive).toMatch(/local array = \{ "first", "before" \}/);
    expect(positive).toMatch(/local array2 = \{ "second" \}/);
    expect(dictionary).toContain("local dictionary =");
  }else expect(positive).toContain("local earlierOne =");
  expect(negative).not.toMatch(/local (array|dictionary)\d* = \{/);
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-preallocated-"));
  try{
    const target=join(dir,"native.luau");
    const run=(src:string)=>{
      writeFileSync(target,`
local record={}
local function observe(a,b,c)
    if c~=nil then assert(b==nil and a~=c and (c[1]=="second" or c[1]=="always")) else assert(b==false) end
    table.insert(record,tostring(a[1] or a.key))
    a.result=#record
    return a,nil,99,nil
end
local M={}
local env=setmetatable({script={Parent={Observe=M}}, require=function(a) assert(a==M);return observe end},{__index=getfenv()})
local a,b,c,d=setfenv(assert(loadstring(${JSON.stringify(src)})),env)()
for _,f in ipairs({a,b,c,d}) do
    local one,two=f(function() table.insert(record,"effect");return "called" end)
    assert(one==two)
    assert(one.result==#record)
end
assert(table.concat(record,",")=="first,box,inline,effect,called")
print(table.concat(record,","))
`);
      return execFileSync(vm,["-O"+profile[1],target],{encoding:"utf8",timeout:5000});
    };
    expect(run(result.source)).toBe(run(read("roster.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
