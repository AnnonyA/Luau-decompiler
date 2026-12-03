import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-keyed-closure-initializers/"+name,import.meta.url));
const cases=["O0","O1","O2"].flatMap(opt=>["g1","g2"].flatMap(g=>["marker","observed"].map(kind=>({opt,g,kind}))));
it.each(cases)("retains native table closure identity without hiding visible writes ($kind $opt $g)",({opt,g,kind})=>{
  const file=kind+"-"+opt+g+".luauc";
  const bytes=read(file);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    read("sha256.txt").toString().split("\n").find(r=>r.endsWith("  "+file))?.split(" ")[0]);
  const r=decompile(bytes,{opcodeEncoding:"official"});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  if(kind==="marker"&&opt==="O0"){
    expect(r.source).toMatch(/\{\s*__tostring = function/);
    expect(r.source).toMatch(/, \{\s*__index = function/);
    expect(r.source).not.toMatch(/__tostring = 0|local function __index/);
  }
  if(kind==="observed")expect(r.source).toMatch(/__tostring = 0 \}\nobserve\(/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-keyed-closure-fields-"));
  try{
    const script=join(dir,"probe.luau");
    const run=(source:string)=>{
      writeFileSync(script,`
local calls, captured = {}, nil
local proto = setfenv(assert(loadstring(${JSON.stringify(source)})), setmetatable({
    setmetatable=function(t, meta)
        table.insert(calls, debug.info(meta.__index or meta.__tostring, "n"))
        return setmetatable(t, meta)
    end,
    observe=function(t)
        assert(rawget(t, "__tostring")==0)
        table.insert(calls, "observed")
        captured=t
    end,
}, {__index=getfenv()}))()
local a,b=proto.item,proto.other
assert(a==proto.item and a~=b and tostring(a)=="item" and tostring(b)=="other")
assert(${kind==="observed"?"captured==getmetatable(a)":"captured==nil"})
assert(getmetatable(a)==getmetatable(b) and debug.info(getmetatable(proto).__index,"n")=="__index")
print(table.concat(calls,","),rawget(proto,"item")==a,rawget(proto,"other")==b)
`);
      return execFileSync(vm,["-"+opt,script],{cwd:dir,encoding:"utf8",timeout:6000});
    };
    expect(run(r.source)).toBe(run(read(kind+".luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("replays the captured pair and open call context in %s",profile=>{
 const stem="formattable-"+profile+".luauc",bytes=read(stem);
 expect(createHash("sha256").update(bytes).digest("hex")).toBe(
   read("sha256.txt").toString().split("\n").find(r=>r.endsWith("  "+stem))?.split(" ")[0]);
 const r=decompile(bytes,{opcodeEncoding:"official"});
 if(!r.ok)throw Error(r.error);
 expect(r.validation).toEqual([]);
 expect(r.source).toContain("__index = function");
 expect(r.source).toContain("__newindex = function");
 if(profile.endsWith("g2"))expect(r.source).toContain("local activeName = label or tostring(t)");
 const vm=process.env.LUVEX_NATIVE_LUAU;
 if(!vm)return;
 const dir=mkdtempSync(join(tmpdir(),"luvex-keyed-metatable-captures-"));
 try{
  const script=join(dir,"probe.luau");
  const run=(source:string)=>{
   writeFileSync(script,`
local calls = {}
local wrap = setfenv(assert(loadstring(${JSON.stringify(source)})), setmetatable({
    setmetatable=function(t, mt)
        table.insert(calls, "set:"..debug.info(mt.__index,"n")..":"..debug.info(mt.__newindex,"n"))
        return setmetatable(t, mt), nil, "tail", nil
    end,
    tostring=function(t)
        table.insert(calls, "fallback")
        return "fallback"
    end,
}, {__index=getfenv()}))()
local t, u = {}, {}
local result = table.pack(wrap(t,"given"))
local other = table.pack(wrap(u))
assert(result[1]==t and other[1]==u)
assert(t.missing=="given:missing" and u.missing=="fallback:missing")
t.value="ok"
assert(t.log=="given:value:ok")
print(table.concat(calls,","),result.n,result[3],other.n,other[3])
`);
   return execFileSync(vm,["-O"+profile[1],script],{cwd:dir,encoding:"utf8",timeout:6000});
  };
  expect(run(r.source)).toBe(run(read("formattable.luau").toString()));
 }finally{rmSync(dir,{recursive:true,force:true});}
});
