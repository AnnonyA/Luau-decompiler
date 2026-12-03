import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-record-call-prefix/"+name,import.meta.url));
it("pins the native record, genuine early effects, and distinct result arities",()=>{
  for(const line of read("sha256.txt").toString().trim().split("\n")){
    const [sha,name]=line.split("  ");
    expect(createHash("sha256").update(read(name!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("preserves record-field indexing, calls, evaluation order and arity in %s",profile=>{
  const vm=process.env.LUVEX_NATIVE_LUAU,dir=vm?mkdtempSync(join(tmpdir(),"luvex-native-record-prefix-")):undefined;
  try{
    for(const name of ["record","real-prefix","open-result","foreign"]){
      const result=decompile(read(name+"-"+profile+".luauc"),{opcodeEncoding:"official"});
      if(!result.ok)throw new Error(result.error);
      expect(result.validation).toEqual([]);
      if(name==="record"&&profile.endsWith("g1")){
        expect(result.source).toMatch(/local ExamplePhase = strict\(/);
        expect(result.source).toMatch(/First = \w+\.create\("a"\)/);
        expect(result.source).toMatch(/Second = \w+\.create\("b"\)/);
      }
      if(name==="real-prefix")expect(result.source).toMatch(/\.create\("a"\)[\s\S]*observe\(\w+\)[\s\S]*First = \w+,/);
      if(name==="foreign"||name==="open-result")expect(result.source).not.toContain("local ExamplePhase =");
      if(!dir||!vm)continue;
      const file=join(dir,"probe.luau");
      const run=(source:string)=>{
        writeFileSync(file,`
local trace={}
local objects={}
local function log(s) trace[#trace+1]=s end
local factoryRef,strictRef,otherRef={},{},{}
local obj=setmetatable({}, {
    __index=function(_,n)
        log("read:"..n)
        assert(n=="create")
        return function(x)
            log("call:"..x)
            local result={label=x}
            objects[x]=result
            return result,nil,"other",nil
        end
    end,
})
local function strict(record,name)
    log("strict:"..name)
    assert(record.First==objects.a and record.Second==objects.b and record.Third==objects.c and record.F9==objects["9"])
    return record,nil,"end",nil
end
local function dependency(ref)
    if ref==factoryRef then log("require:factory");return obj end
    assert(ref==strictRef or ref==otherRef)
    log(if ref==strictRef then "require:strict" else "require:other")
    return strict
end
local env=setmetatable({require=dependency,script={Parent={Factory=factoryRef,strict=strictRef,Other=otherRef}},
    observe=function(v) assert(objects.a==v and objects.b==nil);log("observe:"..v.label) end},{__index=getfenv()})
local out=table.pack(setfenv(assert(loadstring(${JSON.stringify(source)})),env)())
assert(out[1].First==objects.a)
if ${JSON.stringify(name)}=="open-result" then
    assert(out.n==4 and out[2]==nil and out[3]=="end" and out[4]==nil)
else
    assert(out.n==1)
end
print(out.n,table.concat(trace,","))
`);
        return execFileSync(vm,["-O"+profile[1],file],{encoding:"utf8",timeout:5000});
      };
      expect(run(result.source)).toBe(run(read(name+".luau").toString()));
    }
  }finally{if(dir)rmSync(dir,{recursive:true,force:true});}
});
