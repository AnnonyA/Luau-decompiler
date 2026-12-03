import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/explicit-value-guard/${file}`,import.meta.url));
it("pins the distinct branch and short-circuit artifacts",()=>{
 for(const line of read("sha256.txt").toString().trim().split("\n")){
  const [sha,file]=line.split("  ");
  expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
 }
});
it.each(["O0g2","O1g2","O2g2"])("retains the immediate explicit copy rather than weakening to or in %s",profile=>{
 for(const kind of ["explicit","short"] as const){
  const result=decompile(read(`${kind}-${profile}.luauc`),{opcodeEncoding:"official"});
  if(!result.ok)throw Error("decompilation failed");
  expect(result.validation).toEqual([]);
  const explicit=/\(if (\w+) then \1 else fallback\):Lookup\(/;
  if(kind==="explicit")expect(result.source).toMatch(explicit);
  else expect(result.source).toMatch(/\(\w+ or fallback\):Lookup\(/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)continue;
  const dir=mkdtempSync(join(tmpdir(),"luvex-explicit-value-guard-"));
  try{
   const run=(src:string)=>{
    const file=join(dir,"test.luau");
    writeFileSync(file,`
local events, thrown, active = {}, {}, false
local function object(label)
    return {Lookup=function(self,name)
        table.insert(events,label..":"..name)
        return nil, self, nil
    end}
end
local first, second=object("first"),object("second")
local env=setmetatable({}, {__index=function(_,key)
    if key~="fallback" then return getfenv()[key] end
    table.insert(events,"fallback")
    if active then error(thrown,0) end
    return second
end})
local load=assert(loadstring(${JSON.stringify(src)}))
setfenv(load,env)
local use=load()
local a,b,c=table.pack(use(first,"A")),table.pack(use(false,"B")),table.pack(use(nil,"C"))
assert(a.n==3 and b.n==3 and c.n==3 and a[2]==first and b[2]==second and c[2]==second)
active=true
local ok,err=pcall(use,false,"D")
assert(not ok and err==thrown)
print(table.concat(events,","))
`);
    return execFileSync(vm,["-O0",file],{encoding:"utf8",timeout:5000});
   };
   expect(run(result.source)).toBe(run(read(kind+".luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
 }
});
