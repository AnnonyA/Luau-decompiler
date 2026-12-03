import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
const read=(file:string)=>readFileSync(new URL("./fixtures/native-nested-constructor-schedule/"+file,import.meta.url));
const cases=["O0","O1","O2"].flatMap(opt=>["g1","g2"].flatMap(g=>["output","shared"].map(kind=>({opt,g,kind}))));
it.each(cases)("keeps nested constructor effects, returns and identity in $kind $opt $g",({opt,g,kind})=>{
 const f=kind+"-"+opt+g+".luauc",d=read(f);
 expect(createHash("sha256").update(d).digest("hex")).toBe(
   read("sha256.txt").toString().split("\n").find(r=>r.endsWith("  "+f))?.split(" ")[0]);
 const r=decompile(d,{opcodeEncoding:"official"});
 if(!r.ok)throw Error(r.error);
 expect(r.validation).toEqual([]);
 if(kind==="output"&&opt==="O0")expect(r.source).toMatch(/^return \{\s*first = \{/);
 if(kind==="shared")expect(r.source).toMatch(/inspect\(\w+\)/);
 const vm=process.env.LUVEX_NATIVE_LUAU;
 if(!vm)return;
 const dir=mkdtempSync(join(tmpdir(),"luvex-native-nested-schedule-"));
 try{
  const script=join(dir,"trace.luau");
  const run=(text:string)=>{
   writeFileSync(script,`
local trace, stop, seen = {}, {}, nil
local failed
local env=setmetatable({
    observe=function(label)
        table.insert(trace,label)
        if failed and label=="5" then error(stop,0) end
        return {label=label}, nil, "unused"
    end,
    inspect=function(value)
        seen=value
        table.insert(trace,"inspect")
        assert(value.kind=="shared" and value.value.label=="setup")
    end,
}, {__index=getfenv()})
local function build()
    return setfenv(assert(loadstring(${JSON.stringify(text)})),env)()
end
local root=build()
assert(root.second.value.label=="2" and root.third.value.label=="3" and root.sixth.value.label=="6")
assert(${kind==="shared"?"seen==root.first and seen==root.fourth":"seen==nil and root.first~=root.fourth"})
assert(root.first.value~=root.second.value)
print(table.concat(trace,","))
table.clear(trace)
failed=true
local ok,cause=pcall(build)
assert(not ok and cause==stop and trace[#trace]=="5")
print(table.concat(trace,","))
`);
   return execFileSync(vm,["-"+opt,script],{cwd:dir,encoding:"utf8",timeout:6000});
  };
  expect(run(r.source)).toBe(run(read(kind+".luau").toString()));
 }finally{rmSync(dir,{recursive:true,force:true});}
});
