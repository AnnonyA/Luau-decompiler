import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/nested-mutation/${file}`,import.meta.url));
it("pins late mutation inputs and the fully initialized child",()=>{
 for(const line of read("sha256.txt").toString().trim().split("\n")){
  const [hash,file]=line.split("  ");
  expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(hash);
 }
});
it.each(["O0g1","O0g2","O1g2","O2g2"])("keeps the published child accessible for its later writes in %s",profile=>{
 for(const variant of ["prototype","published","private"] as const){
  const output=decompile(read(`${variant}-${profile}.luauc`),{opcodeEncoding:"official"});
  if(!output.ok)throw Error("decompilation failed");
  expect(output.validation).toEqual([]);
  if(variant==="prototype"){
    const method=/function (\w+):get\(/.exec(output.source);
    expect(method?.[1]).toBeTruthy();
    expect(output.source).toMatch(new RegExp("local "+method![1]+"\\b"));
    expect(output.source).toMatch(new RegExp("__index = "+method![1]+"\\b"));
  }
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)continue;
  const dir=mkdtempSync(join(tmpdir(),"luvex-nested-mutation-"));
  try{
   const run=(src:string)=>{
    const path=join(dir,"probe.luau");
    writeFileSync(path,`
local loaded = assert(loadstring(${JSON.stringify(src)}))
local value = loaded()
if ${variant==="prototype"} then
    local a, b = value(), value()
    local meta = getmetatable(a)
    assert(meta==getmetatable(b) and a.get==b.get and a.get==meta.__index.get)
    local result = table.pack(a:get())
    assert(result.n==3 and result[1]=="State" and result[2]==a.handlers and result[3]==false)
else
    assert(value.child.first==1 and value.child.second==false)
end
print("correct nested identity and stores")
`);
    return execFileSync(vm,["-O0",path],{encoding:"utf8",timeout:5000});
   };
   expect(run(output.source)).toBe(run(read(variant+".luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
 }
});
