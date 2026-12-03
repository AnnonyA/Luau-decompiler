import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(filename:string)=>readFileSync(new URL("./fixtures/native-returned-metatable-closures/"+filename,import.meta.url));
const cases=["returned","ordered"].flatMap(kind=>["O0g1","O0g2","O1g2","O2g2"].map(profile=>({kind,profile})));
it.each(cases)("recovers a private returned callback without moving observable lookups or captures ($kind $profile)",({kind,profile})=>{
  const name=kind+"-"+profile+".luauc", bytes=read(name);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    read("sha256.txt").toString().split("\n").find(line=>line.endsWith("  "+name))?.split(" ")[0]);
  const rendered=decompile(bytes,{opcodeEncoding:"official"});
  if(!rendered.ok)throw Error(rendered.error);
  expect(rendered.validation).toEqual([]);
  if(kind==="returned"&&profile.startsWith("O0")){
    expect(rendered.source).toMatch(/return setmetatable\(\{ name = \w+ \}, \{\s+__call = function/);
    expect(rendered.source).not.toMatch(/local function __call|local setmetatable2/);
  }
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const tmp=mkdtempSync(join(tmpdir(),"luvex-native-returned-metatable-"));
  try{
    const run=(body:string)=>{
      const path=join(tmp,"run.luau");
      writeFileSync(path,`
local calls={}
local env=setmetatable({
    observe=function(value) table.insert(calls,"arg:"..value) end,
},{__index=function(_, key)
    if key~="setmetatable" then return getfenv()[key] end
    table.insert(calls,"lookup")
    return function(record,meta)
        table.insert(calls,record.name..":"..debug.info(meta.__call,"n"))
        return setmetatable(record,meta),nil,"tail",nil
    end
end})
local build=setfenv(assert(loadstring(${JSON.stringify(body)})),env)()
local function passthrough(...) return ... end
local one=table.pack(build("first",passthrough))
local two=table.pack(build("second",passthrough))
assert(one[1]~=two[1] and getmetatable(one[1]).__call~=getmetatable(two[1]).__call)
local val=table.pack(one[1](nil,7,nil))
assert(val.n==5 and val[2]=="first" and val[3]==nil and val[4]==7 and val[5]==nil)
print(table.concat(calls,","),one.n,one[3],two.n,two[3],val[1],val.n)
`);
      return execFileSync(vm,["-O"+profile[1],path],{cwd:tmp,encoding:"utf8",timeout:6000});
    };
    expect(run(rendered.source)).toBe(run(read(kind+".luau").toString()));
  }finally{rmSync(tmp,{recursive:true,force:true});}
});
