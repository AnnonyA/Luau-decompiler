import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { decompile } from "../src/decompile.js";

const read = (name: string) => readFileSync(new URL(`./fixtures/native-keyed-stores/${name}`, import.meta.url));
it("pins original empty allocation and true populated literal cases", () => {
  for (const line of read("sha256.txt").toString().trim().split("\n")) {
    const [sha, file] = line.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("retains only the proved native sequential stores in %s", profile => {
  for (const kind of ["sequential","literal"]) {
    const out=decompile(read(`${kind}-${profile}.luauc`),{opcodeEncoding:"official"});
    if(!out.ok)throw Error("decompilation failed");
    expect(out.validation).toEqual([]);
    if(kind==="sequential")expect(out.source).toMatch(/local (\w+) = \{\}[\s\S]*\1\[\w+\.First\]/);
    else expect(out.source).not.toMatch(/\n\w+\[\w+\.First\] = /);
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)continue;
    const dir=mkdtempSync(join(tmpdir(),"luvex-native-keyed-stores-"));
    try {
      const file=join(dir,"test.luau");
      const run=(src:string)=>{
        writeFileSync(file,`
local trace, thrown={},{}
local mode
local names=setmetatable({}, {__index=function(_,key)
    table.insert(trace,key)
    if mode=="nil" and key=="First" then return nil end
    if mode=="throw" and key=="Second" then error(thrown,0) end
    return key=="Third" and "First" or key
end})
local env=setmetatable({require=function() return names end},{__index=getfenv()})
local code=assert(loadstring(${JSON.stringify(src)}))
setfenv(code,env)
local rows=code()
assert(rows.First=="three" and rows.Second=="two" and rows.default=="fallback")
local packed={}
for k,v in pairs(rows) do table.insert(packed,k..":"..v) end
print(table.concat(packed,","))
mode="nil"
table.clear(trace)
local ok,why=pcall(code)
assert(not ok and string.find(tostring(why),"table index is nil",1,true))
print(table.concat(trace,","))
mode="throw"
table.clear(trace)
ok,why=pcall(code)
assert(not ok and why==thrown)
print(table.concat(trace,","))
`);
        return execFileSync(vm,["-"+profile.slice(0,2),file],{encoding:"utf8",timeout:5000});
      };
      expect(run(out.source)).toEqual(run(read(kind+".luau").toString()));
    } finally {
      rmSync(dir,{recursive:true,force:true});
    }
  }
});
