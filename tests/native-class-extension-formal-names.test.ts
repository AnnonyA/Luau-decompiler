import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/native-class-extension-formal-names/${file}`,import.meta.url));
it("pins the original bytecode matrix",()=>{
  for(const line of read("sha256.txt").toString().trim().split("\n")){
    const [sha,file]=line.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g2","O1g1","O1g2","O2g1","O2g2"])("checks the actual donated table without reversing ownership in %s",profile=>{
  const result=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!result.ok)throw new Error(result.error);
  expect(result.validation).toEqual([]);
  expect(result.source).toMatch(/local function include\([A-Za-z_][A-Za-z0-9_]*, mixin\)/);
  expect(result.source).not.toMatch(/local function reversed\([A-Za-z_][A-Za-z0-9_]*, mixin\)/);
  if(profile.endsWith("g2"))expect(result.source).toContain("local function reversed(receiver, payload)");
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-class-extension-formal-names-"));
  try{
    const path=join(dir,"native.luau");
    const run=(src:string)=>{
      writeFileSync(path,`
local include,reversed=assert(loadstring(${JSON.stringify(src)}))()
local events={}
local function observed(label,store)
    return setmetatable(store,{__newindex=function(object,key,value)
        table.insert(events,label .. "." .. key)
        rawset(object,key,value)
    end})
end
local token={}
local receiver=observed("member",{static=observed("static",{})})
local mixin={static={field=token},feature=token}
function mixin:included(target)
    assert(self==mixin and target==receiver)
    assert(target.feature==token and target.static.field==token)
    table.insert(events,"included")
end
assert(include(receiver,mixin)==receiver)
assert(receiver.included==nil and receiver.feature==token)
assert(table.concat(events,",")=="member.feature,static.field,included")
local b={static={},sentinel=token}
local donor={static={staticSentinel=token}}
assert(reversed(b,donor)==b and donor.sentinel==token and b.static.staticSentinel==token)
local ok,reason=pcall(include,receiver,false)
assert(not ok and string.find(reason,"mixin must be a table",1,true))
print(table.concat(events,","),donor.sentinel==token,ok)
`);
      return execFileSync(vm,["-O"+profile[1],path],{encoding:"utf8",timeout:5000});
    };
    expect(run(result.source)).toBe(run(read("observation.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
