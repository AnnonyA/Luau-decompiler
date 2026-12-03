import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
const read=(f:string)=>readFileSync(new URL("./fixtures/native-proxy-contract-names/"+f,import.meta.url));
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("uses the exact exported proxy contract without renaming a different table (%s)",profile=>{
  const vm=process.env.LUVEX_NATIVE_LUAU;
  for(const mode of ["labeled","unrelated"]){
    const file=mode+"-"+profile+".luauc",bytes=read(file);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(
      read("sha256.txt").toString().split("\n").find(line=>line.endsWith("  "+file))?.split(" ")[0]);
    const result=decompile(bytes,{opcodeEncoding:"official"});
    if(!result.ok)throw Error(result.error);
    expect(result.validation).toEqual([]);
    if(mode==="labeled")expect(result.source).toMatch(/local Widget = newproxy\(true\)/);
    else expect(result.source).not.toMatch(/local Widget = newproxy\(true\)/);
    if(!vm)continue;
    const dir=mkdtempSync(join(tmpdir(),"luvex-proxy-contract-"));
    try{
      const run=(src:string)=>{
        const path=join(dir,"probe.luau");
        writeFileSync(path,`
local sealed = {}
local seen,n = nil,0
local env=setmetatable({
    script={Parent={strict=sealed}},
    require=function(request)
        assert(request==sealed)
        return function(t,name)
            assert(name=="Widget")
            n+=1; seen=t
            t.marker="checked"
        end
    end
},{__index=getfenv()})
local value=setfenv(assert(loadstring(${JSON.stringify(src)})),env)()
assert(type(value)=="userdata" and tostring(value)=="DemoWidget" and value.answer==17 and n==1)
assert(seen.answer==${mode==="labeled"?17:29})
assert(value.marker==${mode==="labeled"?'"checked"':"nil"})
print(tostring(value),seen.answer,value.answer,n,value.marker)
`);
        return execFileSync(vm,["-O"+profile[1],path],{encoding:"utf8",timeout:6000});
      };
      expect(run(result.source)).toBe(run(read(mode+".luau").toString()));
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});
