import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/prototype-stores/${file}`,import.meta.url));
it("pins delayed native property stores and constructor negatives",()=>{
 for(const line of read("sha256.txt").toString().trim().split("\n")){
  const [hash,file]=line.split("  ");
  expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(hash);
 }
});
it.each(["O0g1","O0g2","O1g2","O2g2"])("distinguishes explicit prototype writes from a literal in %s",profile=>{
 for(const kind of ["delayed","literal"] as const){
  const result=decompile(read(`${kind}-${profile}.luauc`),{opcodeEncoding:"official"});
  if(!result.ok)throw Error("decompilation failed");
  expect(result.validation).toEqual([]);
  const pattern=/local class = \{\}\s+class.kind = "State"\s+class.ready = false\s+class.handlers = .*freeze/;
  if(kind==="delayed")expect(result.source).toMatch(pattern);
  else expect(result.source).not.toMatch(pattern);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)continue;
  const dir=mkdtempSync(join(tmpdir(),"luvex-prototype-store-"));
  try{
   const run=(src:string)=>{
    const file=join(dir,"test.luau");
    writeFileSync(file,`
local events, handlers = {}, {}
local lib = setmetatable({}, {__index=table})
local env = setmetatable({ table = lib }, {__index=getfenv()})
lib.freeze = function(t)
    assert(next(t)==nil)
    table.insert(events,"handlers")
    lib.freeze = function(m)
        assert(m.__index.kind=="State" and m.__index.ready==false and m.__index.handlers==handlers)
        table.insert(events,"metatable")
        return m
    end
    return handlers
end
local loaded = assert(loadstring(${JSON.stringify(src)}))
setfenv(loaded,env)
local a = loaded()()
local result = table.pack(a:get())
assert(result.n==3 and result[1]=="State" and result[2]==handlers and result[3]==false)
print(table.concat(events,","))
`);
    return execFileSync(vm,["-O0",file],{encoding:"utf8",timeout:5000});
   };
   expect(run(result.source)).toBe(run(read(kind+".luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
 }
});
