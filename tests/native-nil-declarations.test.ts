import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/native-nil-declarations/${file}`,import.meta.url));
it("pins native named nil slots and a read/capture control",()=>{
 for(const line of read("sha256.txt").toString().trim().split("\n")){
  const [sha,file]=line.split("  ");
  expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
 }
});
it.each(["O0g1","O0g2","O1g2","O2g2"])("preserves only names that the native initialization actually contains in %s",profile=>{
 for(const kind of ["unused","observed"] as const){
  const bytes=read(`${kind}-${profile}.luauc`);
  const result=decompile(bytes,{opcodeEncoding:"official"});
  if(!result.ok)throw Error("decompilation failed");
  expect(result.validation).toEqual([]);
  if(kind==="unused"){
    if(profile==="O0g2"){
      expect(result.source).toMatch(/^local disabledProvider = nil\nlocal openHook = nil/m);
      const pruned=decompile(bytes,{opcodeEncoding:"official",keepDeadFunctions:false});
      if(pruned.ok)expect(pruned.source).not.toContain("disabledProvider");
    }else expect(result.source).not.toMatch(/local disabledProvider/);
  }
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)continue;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-nil-"));
  try{
   const run=(src:string)=>{
    const file=join(dir,"test.luau");
    writeFileSync(file,`
local invoke=assert(loadstring(${JSON.stringify(src)}))()
local token={}
local a=table.pack(invoke(nil,token,nil))
assert(a.n==${kind==="observed"?4:3} and a[1]==nil and a[${kind==="observed"?3:2}]==token and a[a.n]==nil)
print(a.n)
`);
    return execFileSync(vm,["-O0",file],{encoding:"utf8",timeout:5000});
   };
   expect(run(result.source)).toBe(run(read(kind+".luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
 }
});
