import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/native-counted-vararg-names/${file}`,import.meta.url));
it("pins the counted pack and deliberately shifted bound",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("keeps captured lengths/values and nil holes in %s",profile=>{
  const result=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});if(!result.ok)throw new Error(result.error);
  expect(result.validation).toEqual([]);
  const [good,bad]=result.source.split("local function negative");
  if(profile.endsWith("g1")){
    expect(good).toContain("local length, values = stash(");
    expect(bad).not.toContain("local length, values");
  }else{
    expect(good).toContain("local size, payload = stash(");
    expect(bad).toContain("local size, payload = includeExtra(");
  }
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-counted-vararg-names-"));
  try{
    const path=join(dir,"native.luau");
    const execute=(src:string)=>{
      writeFileSync(path,`
local positive,negative=assert(loadstring(${JSON.stringify(src)}))()
local token={}
local p=positive(nil,token,7,nil)
local n=negative(nil,token,7,nil)
for _=1,2 do
    local a,b=table.pack(p()),table.pack(n())
    assert(a.n==4 and a[1]==nil and a[2]==token and a[3]==7 and a[4]==nil)
    assert(b.n==5 and b[1]==nil and b[2]==token and b[3]==7 and b[4]==nil and b[5]==nil)
end
assert(select("#",positive()())==0 and select("#",negative()())==1)
print("counted")
`);
      return execFileSync(vm,["-O"+profile[1],path],{encoding:"utf8",timeout:5000});
    };
    expect(execute(result.source)).toBe(execute(read("observations.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
