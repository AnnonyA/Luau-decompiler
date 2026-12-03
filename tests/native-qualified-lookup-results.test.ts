import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
const read=(file:string)=>readFileSync(new URL("./fixtures/native-qualified-lookup-results/"+file,import.meta.url));
it.each(["O0g2","O1g1","O1g2","O2g1","O2g2"])("recovers a qualified noun only for the native tested result (%s)",profile=>{
  const file=profile+".luauc",bytes=read(file);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    read("sha256.txt").toString().split("\n").find(line=>line.endsWith("  "+file))?.split(" ")[0]);
  const out=decompile(bytes,{opcodeEncoding:"official"});
  if(!out.ok)throw Error(out.error);
  expect(out.validation).toEqual([]);
  expect(out.source).toMatch(/local function getResponseByName\(\w+, name\)/);
  expect(out.source).not.toMatch(/local function getResponseByAlias\(\w+, name\)/);
  if(profile.endsWith("g2"))expect(out.source).toContain("local answer = owner.responses[key]");
  expect(out.source).toMatch(/local response = \w+\.responses\[name\]/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-qualified-lookup-"));
  try{
    const script=join(dir,"probe.luau");
    const run=(source:string)=>{
      writeFileSync(script,`
local obj,res,cmd=assert(loadstring(${JSON.stringify(source)}))()
local log={}
local marker={}
local function lookup(label)
    return setmetatable({chosen=marker},{__index=function(_,key) table.insert(log,label..":"..key) end})
end
local owner={responses=lookup("response")}
assert(obj(owner,"chosen")==marker and res(owner,"chosen")==marker and cmd(owner,"chosen")==marker)
local a,e=pcall(obj,owner,"nil")
local b,f=pcall(cmd,owner,"nil")
local c,g=pcall(res,owner,"nil")
assert(not a and not b and not c and e:find("nil (string)",1,true) and
    f:find("nil (table)",1,true) and g:find("nil (string)",1,true))
print(table.concat(log,","))
`);
      return execFileSync(vm,["-O"+profile[1],script],{encoding:"utf8",timeout:5000});
    };
    expect(run(out.source)).toBe(run(read("check.luau").toString()));
  }finally{rmSync(dir,{force:true,recursive:true});}
});
