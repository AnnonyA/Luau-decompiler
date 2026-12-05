import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.js";

const fixture=(name:string)=>readFileSync(new URL(`./fixtures/native-import-records/${name}`,import.meta.url));
it.each(["O2g1","O2g2"])("rebuilds the matching imported field and preserves fallback effects in %s", profile=>{
  for(const kind of ["mixed","early"]){
    const name=`${kind}-${profile}.luauc`, bytes=fixture(name);
    const sha=fixture("sha256.txt").toString().split("\n").find(l=>l.endsWith(name))!.split("  ")[0];
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(sha);
    const result=decompile(bytes,{opcodeEncoding:"official"});
    if(!result.ok)throw Error(result.error);
    expect(result.validation).toEqual([]);
    if(kind==="mixed"){
      expect(result.source).toMatch(/floor = function[\s\S]+?max = math\.max/);
      expect(result.source).not.toMatch(/local \w+ = math\.max/);
      expect(result.source).toMatch(/\(out\)\("mixed",/);
    }
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)continue;
    const dir=mkdtempSync(join(tmpdir(),"luvex-native-import-record-"));
    try{
      const file=join(dir,"test.luau");
      const run=(source:string,opt:string)=>{
        writeFileSync(file,`
local trace, sentinel={}, {}
local epoch=0
local fail=false
local original=getfenv()
local proxy=setmetatable({},{__index=function(_,key)
  assert(key=="max")
  table.insert(trace,"field")
  return function(a,b)
    assert(a==1 and b==2)
    table.insert(trace,"invoke")
    if fail then error(sentinel,0) end
    return nil,7,nil
  end
end})
local env=setmetatable({},{__index=function(_,key)
  if key=="math" then table.insert(trace,"math"); return proxy end
  if key=="out" then
    table.insert(trace,"getout:" .. epoch)
    local saved=epoch
    return function(...)
      local tag,a,b,c,d=...
      assert(select("#",...)==5 and tag=="mixed" and a=="mock:1.5" and b==nil and c==7 and d==nil)
      table.insert(trace,"out:" .. saved)
    end
  end
  if key=="tostring" then
    table.insert(trace,"getstr")
    return function(value)
      epoch+=1
      table.insert(trace,"str")
      return tostring(value)
    end
  end
  return original[key]
end})
local f=assert(loadstring(${JSON.stringify(source)}))
setfenv(f,env)
f()
print(table.concat(trace,","))
trace={};epoch=0;fail=true
local ok, why=pcall(f)
print(ok, why==sentinel, table.concat(trace,","))
`);
        return execFileSync(vm,[opt,file],{encoding:"utf8",timeout:7000});
      };
      const expected="math,field,getout:0,getstr,str,invoke,out:0\nfalse\ttrue\tmath,field,getout:0,getstr,str,invoke\n";
      for(const opt of ["-O0","-O1","-O2"]){
        expect(run(fixture(`${kind}.luau`).toString(),opt)).toBe(expected);
        expect(run(result.source,opt)).toBe(expected);
      }
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});
