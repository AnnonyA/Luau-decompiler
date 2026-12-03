import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-ordered-assertion-labels/"+name,import.meta.url));
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("labels only a complete native ordered signature (%s)",profile=>{
  const filename=profile+".luauc",bytes=read(filename);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    read("sha256.txt").toString().split("\n").find(row=>row.endsWith("  "+filename))?.split("  ")[0]);
  const result=decompile(bytes,{opcodeEncoding:"official"});
  if(!result.ok)throw Error(result.error);
  expect(result.validation).toEqual([]);
  if(profile!=="O0g1")expect(result.source).toContain("local function range(firstItem, lastItem, strideItem)");
  if(profile.endsWith("g1"))expect(result.source).not.toMatch(/function swapped\([^)]*\bleftItem\b/);
  else expect(result.source).toContain("local function conflicting(canonical, bound, increment)");
  expect(result.source).not.toMatch(/function\s*[\w]*\([^)]*\bfirstShadow\b/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-ordered-assertions-"));
  try{
    const run=(source:string)=>{
      const target=join(dir,"trace.luau");
      writeFileSync(target,`
local names={}
local env=setmetatable({
    type=function(x) table.insert(names, "type:"..tostring(x)) return type(x) end,
    assert=function(ok,message) table.insert(names, message) return assert(ok,message) end,
},{__index=getfenv()})
local range, swapped, actual, lookup, alternate=setfenv(assert(loadstring(${JSON.stringify(source)})),env)()
local r=table.pack(range(3,4,2))
assert(r.n==4 and r[1]==11 and r[2]==nil and r[3]==2 and r[4]==nil)
local s=table.pack(swapped(1,3,8))
assert(s.n==4 and s[1]==1 and s[2]==nil and s[3]==3 and s[4]==8)
assert(lookup("an_absent_test_value")==nil and actual(1,2,3)==1)
local good,x,y,z=pcall(alternate,{},true,29)
assert(good and type(x)=="table" and y==true and z==29)
local ok,err=pcall(range,3,"bad",2)
assert(not ok and tostring(err):find("lastItem must be a number",1,true))
ok,err=pcall(alternate,false,true,1)
assert(not ok and tostring(err):find("firstShadow must be a number",1,true))
print(table.concat(names, "|"))
`);
      return execFileSync(vm,["-O"+profile[1],target],{encoding:"utf8",timeout:6000});
    };
    expect(run(result.source)).toBe(run(read("labels.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
