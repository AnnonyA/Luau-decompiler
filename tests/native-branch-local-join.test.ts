import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/native-branch-join/${file}`,import.meta.url));
it("pins the shared result slot and distinct-local control",()=>{
 for(const line of read("sha256.txt").toString().trim().split("\n")){
  const [sha,file]=line.split("  ");
  expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
 }
});
it.each(["O1g2","O2g2"])("rejoins native return aliases without merging separate locals in %s",profile=>{
 for(const kind of ["joined","separate"] as const){
  const result=decompile(read(`${kind}-${profile}.luauc`),{opcodeEncoding:"official"});
  if(!result.ok)throw Error("decompilation failed");
  expect(result.validation).toEqual([]);
  const joined=/local result\s+if flag then\s+result = make\("server"\)[\s\S]+else\s+result = make\("client"\)/;
  if(kind==="joined")expect(result.source).toMatch(joined);
  else expect(result.source).not.toMatch(joined);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)continue;
  const dir=mkdtempSync(join(tmpdir(),"luvex-branch-result-"));
  try{
   const run=(src:string)=>{
    const file=join(dir,"test.luau");
    writeFileSync(file,`
local seen, created, thrown = {}, {}, {}
local env = setmetatable({}, {__index=getfenv()})
env.make = function(name)
    table.insert(seen,name)
    local object = setmetatable({}, {__newindex=function(self,k,v)
        table.insert(seen,k..":"..v)
        rawset(self,k,v)
    end})
    table.insert(created,object)
    return object,nil,"ignored"
end
local failing = false
env.validate = function(value)
    assert(value==created[#created])
    table.insert(seen,"validate")
    if failing then error(thrown,0) end
end
local init = assert(loadstring(${JSON.stringify(src)}))
setfenv(init,env)
local build=init()
local a,b=table.pack(build(true)),table.pack(build(false))
assert(a.n==1 and b.n==1 and a[1]==created[1] and b[1]==created[2])
assert(a[1].mark=="server" and b[1].mark==nil)
failing=true
local ok,why=pcall(build,false)
assert(not ok and why==thrown)
print(table.concat(seen,","))
`);
    return execFileSync(vm,["-O0",file],{encoding:"utf8",timeout:5000});
   };
   expect(run(result.source)).toBe(run(read(kind+".luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
 }
});
