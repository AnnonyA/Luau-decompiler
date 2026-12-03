import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/native-observer-scope-names/${file}`,import.meta.url));
it("pins a genuine observer key and an unrelated connection list",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("uses observer cleanup evidence without replacing native names in %s",profile=>{
  const result=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});if(!result.ok)throw new Error(result.error);
  expect(result.validation).toEqual([]);
  if(profile.endsWith("g1")){
    expect(result.source).toMatch(/\.apply\([^,]+, scope,/);
    expect(result.source).toMatch(/\.apply\([^,]+, list,/);
    expect(result.source).toMatch(/insert\)?\(scope, /);
  }else{
    expect(result.source).toMatch(/\.apply\(_self, cleanup, callback, target\)/);
    expect(result.source).not.toContain(", scope,");
  }
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-observer-scope-"));
  try{
    const path=join(dir,"native.luau");
    const execute=(src:string)=>{
      writeFileSync(path,`
local key,unrelated=assert(loadstring(${JSON.stringify(src)}))()
local signal,connection={},{}
local calls=0
local callback=function(v) assert(v==connection); calls+=1 end
signal.Connect=function(self,fn)
    assert(self==signal and fn==callback)
    fn(connection)
    return connection
end
local scope,list={},{}
key:apply(scope,callback,{Signal=signal})
unrelated:apply(list,callback,{Signal=signal})
assert(#scope==1 and #list==1 and scope[1]==connection and list[1]==connection and calls==2)
print(calls)
`);
      return execFileSync(vm,["-O"+profile[1],path],{encoding:"utf8",timeout:5000});
    };
    expect(execute(result.source)).toBe(execute(read("observations.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
