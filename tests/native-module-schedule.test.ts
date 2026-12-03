import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
const read=(name:string)=>readFileSync(new URL("./fixtures/native-module-schedule/"+name,import.meta.url));
const pairs=["O0","O1","O2"].flatMap(opt=>["g1","g2"].flatMap(g=>["setup","effect"].map(kind=>({opt,g,kind}))));
it.each(pairs)("restores only closed native module schedules ($kind $opt$g)",({opt,g,kind})=>{
 const stem=kind+"-"+opt+g+".luauc";
 const bytes=read(stem);
 expect(createHash("sha256").update(bytes).digest("hex")).toBe(
   read("sha256.txt").toString().split("\n").find(row=>row.endsWith("  "+stem))?.split(" ")[0]);
 const output=decompile(bytes,{opcodeEncoding:"official"});
 if(!output.ok)throw Error(output.error);
 expect(output.validation).toEqual([]);
 if(kind==="setup"){
  expect(output.source).toMatch(/^local \w+ = \{ version = 1 \}\nlocal \w+ = \{\}\nlocal \w+ = nil\nlocal \w+ = 0/);
 }else{
  expect(output.source).toMatch(/function \w+\.set\([\s\S]*\nobserve\(\w+\)\n[\s\S]*function \w+\.get\(/);
 }
 const vm=process.env.LUVEX_NATIVE_LUAU;
 if(!vm)return;
 const dir=mkdtempSync(join(tmpdir(),"luvex-module-schedule-"));
 try{
  const script=join(dir,"trace.luau");
  const run=(source:string)=>{
   writeFileSync(script,`
local traces, observed = {}, nil
local m = setfenv(assert(loadstring(${JSON.stringify(source)})), setmetatable({observe=function(t)
    assert(type(t.set)=="function" and t.get==nil and t.version==1)
    observed=t
    table.insert(traces,"before-get")
end}, {__index=getfenv()}))()
assert(${kind==="effect"?"observed==m":"observed==nil"})
local token={}
local first,count=m.set(token)
assert(first==nil and count==1)
local again,index=m.get()
assert(again==token and index==1)
m.bind("k", function(...)
    local p=table.pack(...)
    assert(p.n==4 and p[1]==token and p[2]==nil and p[3]==1 and p[4]==nil)
    return false,nil,7,nil
end)
local a=table.pack(m.notify("k"))
assert(a.n==4 and a[1]==false and a[2]==nil and a[3]==7 and a[4]==nil)
print(table.concat(traces,","),a.n,a[3])
`);
   return execFileSync(vm,["-"+opt,script],{cwd:dir,encoding:"utf8",timeout:6000});
  };
  expect(run(output.source)).toBe(run(read(kind+".luau").toString()));
 }finally{rmSync(dir,{recursive:true,force:true});}
});
