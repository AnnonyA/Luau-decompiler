import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {it,expect} from "vitest";
import {decompile} from "../src/decompile.js";
const read=(n:string)=>readFileSync(new URL("./fixtures/native-closure-local-bindings/"+n,import.meta.url));
const profiles=["O0","O1","O2"].flatMap(opt=>["g1","g2"].flatMap(g=>["atomic","preceded"].map(mode=>({opt,g,mode}))));
it.each(profiles)("retains local closure initialization and prior observations ($mode $opt $g)",({opt,g,mode})=>{
 const f=mode+"-"+opt+g+".luauc",bytes=read(f);
 expect(createHash("sha256").update(bytes).digest("hex")).toBe(
   read("sha256.txt").toString().split("\n").find(r=>r.endsWith("  "+f))?.split(" ")[0]);
 const r=decompile(bytes,{opcodeEncoding:"official"});
 if(!r.ok)throw Error(r.error);
 expect(r.validation).toEqual([]);
 if(mode==="atomic")expect(r.source).toContain("local function advance(");
 else expect(r.source).toMatch(/local advance = nil\s+observe\([\s\S]*function advance\(/);
 const vm=process.env.LUVEX_NATIVE_LUAU;
 if(!vm)return;
 const dir=mkdtempSync(join(tmpdir(),"luvex-native-closure-local-"));
 try{
  const script=join(dir,"trace.luau");
  const run=(s:string)=>{
   writeFileSync(script,`
local seen = {}
local maker = setfenv(assert(loadstring(${JSON.stringify(s)})),setmetatable({
    observe=function(getter)
        assert(getter()==nil)
        table.insert(seen,getter)
    end,
},{__index=getfenv()}))()
local add, fire = maker()
local add2, fire2 = maker()
assert(add~=add2 and fire~=fire2 and debug.info(add,"n")=="advance")
assert(${mode==="preceded"?"seen[1]()==add and seen[2]()==add2":"#seen==0"})
local a = table.pack(add(1))
assert(a.n==4 and type(a[1])=="function" and a[2]==nil and a[3]==1 and a[4]==nil)
local remove
fire(function(ready)
    remove=add(2)
    assert(ready[1]==true and ready[2]==nil)
end)
fire(function(ready)
    assert(ready[1]==true and ready[2]==true)
    remove()
end)
fire2(function(ready)
    assert(next(ready)==nil)
end)
print(#seen,a.n,a[3],debug.info(add,"n"))
`);
   return execFileSync(vm,["-"+opt,script],{cwd:dir,encoding:"utf8",timeout:6000});
  };
  expect(run(r.source)).toBe(run(read(mode+".luau").toString()));
 }finally{rmSync(dir,{recursive:true,force:true});}
});
