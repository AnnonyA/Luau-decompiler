import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
const read=(name:string)=>readFileSync(new URL("./fixtures/native-index-transfer-guards/"+name,import.meta.url));
const cases=["O0","O1","O2"].flatMap(opt=>["g1","g2"].flatMap(g=>["positive","continue"].map(kind=>({opt,g,kind}))));
it.each(cases)("preserves guarded indexed transfers in $kind $opt $g",({opt,g,kind})=>{
 const f=kind+"-"+opt+g+".luauc",bytes=read(f);
 expect(createHash("sha256").update(bytes).digest("hex")).toBe(
   read("sha256.txt").toString().split("\n").find(r=>r.endsWith("  "+f))?.split(" ")[0]);
 const r=decompile(bytes,{opcodeEncoding:"official"});
 if(!r.ok)throw Error(r.error);
 expect(r.validation).toEqual([]);
 expect(r.source.includes("continue")).toBe(kind==="continue");
 const vm=process.env.LUVEX_NATIVE_LUAU;
 if(!vm)return;
 const dir=mkdtempSync(join(tmpdir(),"luvex-native-index-guard-"));
 try{
  const script=join(dir,"trace.luau");
  const run=(source:string)=>{
   writeFileSync(script,`
local skip, keep = {}, {}
local lookup = {}
local ignored = setmetatable({}, {__index=function(_, v)
    table.insert(lookup,v==skip and "skip" or v==keep and "keep" or "zero")
    if v==skip then return 0 end
    if v==keep then return false end
end})
local fn=assert(loadstring(${JSON.stringify(source)}))()
local input={skip,keep,0}
local result=fn(input,ignored)
assert(result~=input and result[1]==nil and result[2]==keep and result[3]==0)
assert(table.concat(lookup,",")=="skip,keep,zero")
print(table.concat(lookup,","),result[3],result[2]==keep)
`);
   return execFileSync(vm,["-"+opt,script],{cwd:dir,encoding:"utf8",timeout:6000});
  };
  expect(run(r.source)).toBe(run(read(kind+".luau").toString()));
 }finally{rmSync(dir,{recursive:true,force:true});}
});
