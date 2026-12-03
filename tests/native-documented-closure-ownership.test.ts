import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-documented-closure-ownership/"+name,import.meta.url));
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("requires agreement of both captured wrapper exports (%s)",profile=>{
  const filename=profile+".luauc",bytes=read(filename);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    read("sha256.txt").toString().split("\n").find(row=>row.endsWith("  "+filename))?.split("  ")[0]);
  const result=decompile(bytes,{opcodeEncoding:"official"});
  if(!result.ok)throw Error(result.error);
  expect(result.validation).toEqual([]);
  if(profile==="O1g1")expect(result.source).toMatch(/local take_n = function\(/);
  expect(result.source).not.toMatch(/local alleged = function\(/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-export-owners-"));
  try{
    const run=(source:string)=>{
      const target=join(dir,"trace.luau");
      writeFileSync(target,`
local observed
local token={}
local env=setmetatable({observe=function(a,b)
    assert(a~=b and next(a)==nil and next(b)==nil)
    observed={a,b}
end},{__index=getfenv()})
local x,y=setfenv(assert(loadstring(${JSON.stringify(source)})),env)()
assert(observed[1]==x and observed[2]==y)
assert(x.take_n.raw==y.take_n.raw and x.alleged.raw==y.different.raw and x.take_n.raw~=x.alleged.raw)
local function sink(n,a,b,c)
    assert(n==2 and a==nil and b==token and c==nil)
    return nil,b,nil
end
local a=table.pack(x.take_n(2,sink,nil,token,nil))
local b=table.pack(y.take_n.invoke(2,sink,nil,token,nil))
assert(a.n==3 and a[1]==nil and a[2]==token and a[3]==nil)
assert(b.n==3 and b[1]==nil and b[2]==token and b[3]==nil)
local r,s=pcall(x.take_n,-1,sink)
assert(not r and tostring(s):find("invalid first argument to take_n",1,true))
r,s=pcall(x.alleged,-1)
assert(not r and tostring(s):find("invalid first argument to alleged",1,true))
print(a.n,b.n,debug.info(x.take_n.raw,"n"),debug.info(x.alleged.raw,"n"))
`);
      return execFileSync(vm,["-O"+profile[1],target],{encoding:"utf8",timeout:6000});
    };
    expect(run(result.source)).toBe(run(read("exports.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
