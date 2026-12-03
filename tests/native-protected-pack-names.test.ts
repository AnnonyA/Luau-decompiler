import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/native-protected-pack-names/${file}`,import.meta.url));
it("pins protected result packing and a negative shifted-length protocol",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("uses counted packet roles without renaming debug locals in %s",profile=>{
  const result=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});if(!result.ok)throw new Error(result.error);
  expect(result.validation).toEqual([]);
  const [genuine,wrong]=result.source.split("local function independent");
  if(profile.endsWith("g1")){
    expect(genuine).toContain("local ok, resultLength, result = protective(");
    expect(wrong).not.toContain("resultLength");
  }else{
    expect(genuine).toContain("local passed, total, payload = protective(");
    expect(wrong).toContain("local passed, total, payload = unrelated(");
  }
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-protected-pack-names-"));
  try{
    const path=join(dir,"native.luau");
    const execute=(src:string)=>{
      writeFileSync(path,`
local invoke,independent=assert(loadstring(${JSON.stringify(src)}))()
local errors, token = 0,{}
local function handler(e)
    assert(e==token)
    errors+=1
    return e
end
local function echo(...) return ... end
local values=table.pack(invoke(echo,handler,nil,token,7,nil))
assert(values.n==4 and values[1]==nil and values[2]==token and values[3]==7 and values[4]==nil)
local shifted=table.pack(independent(echo,handler,nil,token,7,nil))
assert(shifted.n==5 and shifted[2]==token and shifted[3]==7 and shifted[5]==nil)
local fail=table.pack(invoke(function() error(token,0) end,handler))
assert(fail.n==3 and fail[1]==nil and fail[2]==token and fail[3]==nil and errors==1)
print(values.n,shifted.n,fail.n,errors)
`);
      return execFileSync(vm,["-O"+profile[1],path],{encoding:"utf8",timeout:5000});
    };
    expect(execute(result.source)).toBe(execute(read("observations.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
