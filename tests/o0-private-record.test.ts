import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/o0-private-record/${file}`,import.meta.url));
it("pins the O0 field-packet bytes and observation controls",()=>{
  for(const line of read("sha256.txt").toString().trim().split("\n")){
    const [hash,name]=line.split("  ");
    expect(createHash("sha256").update(read(name!)).digest("hex")).toBe(hash);
  }
});

it.each([1,2])("folds private records but not observed records at O0g%i",g=>{
  for(const kind of ["constructor","nested","prefixed","mixed","wrapped","wrapped-separate","observed"] as const){
    const bytes=read(`${kind}-O0g${g}.luauc`);
    const result=decompile(bytes,{opcodeEncoding:"official"});
    if(!result.ok)throw Error("decompilation failed");
    expect(result.validation).toEqual([]);
    if(kind==="constructor"){
      expect(result.source).toMatch(/= \{\s+first = require\(Fields.first\),\s+second = require\(Fields.second\),\s+third = require\(Fields.third\)/);
    }else if(kind==="nested"){
      expect(result.source).toMatch(/= \{\s+first = require\(Fields.first\),\s+second = require\(Fields.group.second\),\s+third = require\(Fields.third\)/);
    }else if(kind==="prefixed"){
      expect(result.source).toMatch(/= \{\s+version = \{[\s\S]*?isRelease = false,[\s\S]*?\},\s+first = require\(Fields.first\),\s+second = require\(Fields.group.second\)/);
    }else if(kind==="mixed"){
      expect(result.source).toMatch(/= \{\s+first = require\(Fields.first\),\s+extra = \w+\.selected,\s+second = require\(Fields.second\),[\s\S]*?empty = \{\}/);
    }else if(kind==="wrapped"){
      expect(result.source).toMatch(/= \(Box.finish\)\(\{\s+first = require\(Fields.first\)/);
    }else if(kind==="wrapped-separate"){
      expect(result.source).toMatch(/observe\([^)]*\)[\s\S]*= \(?\w+\)?\(\w+\)/);
      expect(result.source).not.toMatch(/Box.finish\)\(\{/);
    }else{
      expect(result.source).toMatch(/observe\(/);
      expect(result.source).toMatch(/observe\([^)]*\)[\s\S]*second/);
    }
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)continue;
    const dir=mkdtempSync(join(tmpdir(),"luvex-o0-record-"));
    try{
      const run=(source:string,throws:boolean)=>{
        const harness=`
local events, originalError, reference = {}, {}, {}
local wrapperCalls = 0
local function add(e) table.insert(events,e) end
local env = setmetatable({}, {__index = getfenv()})
env.require = function(x) add("old:"..x); return reference, nil, "overflow" end
env.acquire = function()
    return setmetatable({}, {__index = function(_, key)
        add("holder:"..key)
        return reference
    end})
end
env.Box = setmetatable({}, {__index = function(_, key)
    assert(key=="finish")
    add("wrapper")
    return function(t) wrapperCalls += 1; add("finish:old"); return t end
end})
env.Fields = setmetatable({}, {__index = function(_, k)
    add(k)
    if k == "first" then
        env.require = function(x) add("new:"..x); return nil, reference end
        env.Box = {finish = function() error("late wrapper lookup",0) end}
    end
    if k == "group" then
        return setmetatable({}, {__index = function(_, nestedKey)
            add("nested:"..nestedKey)
            if ${throws} then error(originalError,0) end
            return nestedKey
        end})
    end
    if ${throws} and k == "second" then error(originalError,0) end
    return k
end})
local observed
env.observe = function(t)
    observed=t
    add("observed")
    assert(t.first==reference and t.second==nil and t.third==nil)
end
local f, why=loadstring(${JSON.stringify(source)})
assert(f,why)
setfenv(f,env)
local ok, r=pcall(f)
if ${throws} then
    assert(not ok and r==originalError and wrapperCalls==0)
else
    assert(ok and r.first==reference and r.alias==reference and r.second==nil and r.third==nil)
    assert((observed==r)==${kind==="observed"||kind==="wrapped-separate"})
    assert(wrapperCalls==${kind==="wrapped"||kind==="wrapped-separate"?1:0})
    if ${kind==="mixed"} then
        assert(r.extra==reference and type(r.empty)=="table" and r.empty~=reference)
    end
    if ${kind==="prefixed"} then
        assert(r.version.major==0 and r.version.minor==4 and r.version.isRelease==false)
    end
end
print(table.concat(events,","))
`;
        const p=join(dir,"run.luau");writeFileSync(p,harness);
        return execFileSync(vm,["-O0",p],{encoding:"utf8",timeout:5000});
      };
      for(const throws of [false,true]){
        const expected=run(read(kind+".luau").toString(),throws);
        expect(run(result.source,throws)).toBe(expected);
        expect(expected).toContain("first,old:first");
        if(kind==="wrapped"||kind==="wrapped-separate"){
          expect(expected).toMatch(/^wrapper,first,old:first/);
          if(!throws)expect(expected).toContain("finish:old");
        }
        if(kind==="mixed")expect(expected).toContain("first,old:first,holder:selected,second");
        if(kind==="nested"||kind==="prefixed")expect(expected).toContain("group,nested:second");
      }
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});
