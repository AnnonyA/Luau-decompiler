import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
const read=(file:string)=>readFileSync(new URL(`./fixtures/native-lookup-formal-names/${file}`,import.meta.url));
it("pins lookup failure and conflicting runtime evidence",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g2","O1g1","O1g2","O2g1","O2g2"])("links the example to the actual lookup key in %s",profile=>{
  const out=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!out.ok)throw new Error(out.error);
  expect(out.validation).toEqual([]);
  expect(out.source).toMatch(/local function lookup\([A-Za-z_][A-Za-z0-9_]*, item\)/);
  expect(out.source).not.toMatch(/local function different\([^)]*\bitem\b/);
  if(profile.endsWith("g2"))expect(out.source).toContain("local function canonical(world, handle)");
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-lookup-formal-names-"));
  try{
    const path=join(dir,"native.luau");
    const run=(src:string)=>{
      writeFileSync(path,`
local lookup,different,canonical=assert(loadstring(${JSON.stringify(src)}))()
local log={}
local function mark(name)
    return setmetatable({}, {__tostring=function() table.insert(log,name) return name end})
end
local present,missing=mark("present"),mark("missing")
local world=setmetatable({rects={[present]={x=1,y=nil,w=3,h=nil}}}, {__tostring=function()
    table.insert(log,"world")
    return "world"
end})
local packet=table.pack(lookup(world,present))
local control=table.pack(canonical(world,present))
assert(packet.n==4 and packet[1]==1 and packet[2]==nil and packet[3]==3 and packet[4]==nil)
assert(control.n==4 and control[3]==3 and #log==0)
local a,why=pcall(lookup,world,missing)
local b,other=pcall(different,world,missing)
assert(not a and not b and why:find("Item missing",1,true) and other:find("Item world",1,true))
assert(table.concat(log,",")=="missing,world")
print(packet.n,control.n,a,b,table.concat(log,","))
`);
      return execFileSync(vm,["-O"+profile[1],path],{encoding:"utf8",timeout:5000});
    };
    expect(run(out.source)).toBe(run(read("observation.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
