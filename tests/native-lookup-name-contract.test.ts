import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
const read=(f:string)=>readFileSync(new URL("./fixtures/native-lookup-name-contract/"+f,import.meta.url));
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("names only the evidenced getter operand (%s)",profile=>{
  const file=profile+".luauc",bytes=read(file);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    read("sha256.txt").toString().split("\n").find(l=>l.endsWith("  "+file))?.split(" ")[0]);
  const out=decompile(bytes,{opcodeEncoding:"official"});
  if(!out.ok)throw Error(out.error);
  expect(out.validation).toEqual([]);
  expect(out.source).toMatch(/function \w+\.GetService\(serviceName(?:: string)?\)/);
  expect(out.source).not.toMatch(/function \w+\.GetController\(controllerName\)/);
  expect(out.source).not.toMatch(/function \w+\.GetObject\(serviceName\)/);
  expect(out.source).not.toMatch(/function \w+\.GetAdmin\(adminName/);
  if(profile.endsWith("g2"))expect(out.source).toMatch(/function \w+\.GetController\(handle/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-lookup-contract-"));
  try{
    const path=join(dir,"probe.luau");
    const run=(src:string)=>{
      writeFileSync(path,`
local events={}
local env=setmetatable({
    type=function(x)
        local result=type(x)
        table.insert(events,result)
        return result,nil,"unused"
    end
},{__index=getfenv()})
local api=setfenv(assert(loadstring(${JSON.stringify(src)})),env)()
assert(api.GetService("first")=="first" and api.GetController("second")=="second")
local first, errA=pcall(api.GetService, 17)
local second, errB=pcall(api.GetController, 17)
local third, errC=pcall(api.GetObject, 17)
assert(not first and not second and not third)
assert(errA:find("got number",1,true) and errB:find("got nil",1,true) and errC:find("got number",1,true))
print(table.concat(events,","))
`);
      return execFileSync(vm,["-O"+profile[1],path],{encoding:"utf8",timeout:6500});
    };
    expect(run(out.source)).toBe(run(read("check.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
