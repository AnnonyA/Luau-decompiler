import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.js";

const fixture=(name:string)=>readFileSync(new URL(`./fixtures/native-o0-mixed-records/${name}`,import.meta.url));
it.each(["O0g1","O0g2"])("rejoins O0 records without exposing a different native call frame in %s", profile=>{
  for(const kind of ["mixed","early"]){
    const name=`${kind}-${profile}.luauc`, bytes=fixture(name);
    const sha=fixture("sha256.txt").toString().split("\n").find(l=>l.endsWith(name))!.split("  ")[0];
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(sha);
    const result=decompile(bytes,{opcodeEncoding:"official"});
    if(!result.ok)throw Error(result.error);
    expect(result.validation).toEqual([]);
    if(kind==="mixed"){
      expect(result.source).toMatch(/walk = function[\s\S]+?max = math\.max/);
      expect(result.source).toMatch(/\(true and \w+\.walk\)\(\)/);
    } else expect(result.source).toContain("local function walk");
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)continue;
    const dir=mkdtempSync(join(tmpdir(),"luvex-native-o0-mixed-record-"));
    try{
      const file=join(dir,"test.luau");
      const run=(source:string,opt:string)=>{
        writeFileSync(file,`
local trace, sentinel={},{}
local reject=false
local base=getfenv()
local env=setmetatable({},{__index=function(_,key)
  if key=="math" then
    table.insert(trace,"math")
    return setmetatable({},{__index=function(_,member)
      assert(member=="max")
      table.insert(trace,"field")
      return function(a,b)
        assert(a==1 and b==2)
        table.insert(trace,"call")
        if reject then error(sentinel,0) end
        return nil,7,nil
      end
    end})
  end
  if key=="out" then
    table.insert(trace,"lookup")
    return function(...)
      assert(select("#",...)==5)
      local tag,frame,first,second,last=...
      assert(tag=="records" and frame=="walk" and first==nil and second==7 and last==nil)
      table.insert(trace,frame)
    end
  end
  return base[key]
end})
local f=assert(loadstring(${JSON.stringify(source)}))
setfenv(f,env)
f()
print(table.concat(trace,","))
trace={};reject=true
local ok,why=pcall(f)
print(ok,why==sentinel,table.concat(trace,","))
`);
        return execFileSync(vm,[opt,file],{encoding:"utf8",timeout:7000});
      };
      const expected="math,field,lookup,call,walk\nfalse\ttrue\tmath,field,lookup,call\n";
      // The frozen source is an O0 activation contract. At O2 the
      // compiler may newly inline an unguarded table field and expose a
      // different frame; the recovered record must keep the original one.
      expect(run(fixture(`${kind}.luau`).toString(),"-O0")).toBe(expected);
      for(const opt of kind==="mixed"?["-O0","-O1","-O2"]:["-O0"]) {
        expect(run(result.source,opt)).toBe(expected);
      }
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});
