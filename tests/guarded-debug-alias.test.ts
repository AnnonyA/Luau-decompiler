import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/guarded-debug-alias/${file}`,import.meta.url));
it("pins a coalesced shadow and a true multiline conjunction",()=>{
 for(const line of read("sha256.txt").toString().trim().split("\n")){
  const [sha,file]=line.split("  ");
  expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
 }
});
it.each(["O0g2","O1g2","O2g2"])("retains the proven alias without inventing one in %s",profile=>{
 for(const kind of ["shadow","combined"] as const){
  const result=decompile(read(`${kind}-${profile}.luauc`),{opcodeEncoding:"official"});
  if(!result.ok)throw Error("decompilation failed");
  expect(result.validation).toEqual([]);
  const shadow=/if tag == "table" then\s+local x = x\s+if typeof\(x.kind\) == "string" then/;
  if(kind==="shadow")expect(result.source).toMatch(shadow);
  else expect(result.source).not.toMatch(/local x = x/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)continue;
  const dir=mkdtempSync(join(tmpdir(),"luvex-guarded-alias-"));
  try{
   const run=(src:string)=>{
    const file=join(dir,"test.luau");
    writeFileSync(file,`
local classify = assert(loadstring(${JSON.stringify(src)}))()
local reads, thrown = 0, {}
local obj = setmetatable({}, {__index=function(_, k)
    assert(k=="kind")
    reads+=1
    if reads==1 then return "string" end
    if reads==2 then return false end
    if reads==3 then return nil end
    error(thrown,0)
end})
assert(classify(7)=="number" and reads==0)
assert(classify(obj)==false and reads==2)
assert(classify(obj)=="table" and reads==3)
local ok, err=pcall(classify,obj)
assert(not ok and err==thrown and reads==4)
print("same guard, reads, false and exception identity")
`);
    return execFileSync(vm,["-O0",file],{encoding:"utf8",timeout:5000});
   };
   expect(run(result.source)).toBe(run(read(kind+".luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
 }
});
