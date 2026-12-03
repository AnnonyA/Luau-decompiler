import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { decompile } from "../src/decompile.js";

const read = (name: string) => readFileSync(new URL(`./fixtures/native-branch-stores/${name}`, import.meta.url));
it("pins early native return line versus a separately authored return", () => {
  for (const line of read("sha256.txt").toString().trim().split("\n")) {
    const [sha, file] = line.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O1g2","O2g2"])("keeps calls, stores, and scalar return arity in %s", profile => {
  for (const kind of ["shared","distinct"]) {
    const out=decompile(read(`${kind}-${profile}.luauc`),{opcodeEncoding:"official"});
    if(!out.ok)throw Error("decompilation failed");
    expect(out.validation).toEqual([]);
    expect(out.source.match(/return target\b/g)).toHaveLength(kind==="shared"?1:2);
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)continue;
    const dir=mkdtempSync(join(tmpdir(),"luvex-native-branch-stores-"));
    try {
      const file=join(dir,"test.luau");
      const run=(src:string)=>{
        writeFileSync(file,`
local fn=assert(loadstring(${JSON.stringify(src)}))()
local trace,thrown,key={}, {}, {}
local fail
local receiver=setmetatable({}, {__newindex=function(_,k,v)
    assert(k==key)
    table.insert(trace,"store:"..tostring(v))
    if fail=="store" then error(thrown,0) end
end})
local function left()
    table.insert(trace,"left")
    if fail=="left" then error(thrown,0) end
    return nil,9,nil
end
local function right() table.insert(trace,"right"); return false,nil,11 end
for _,enabled in ipairs({true,false}) do
    local r=table.pack(fn(receiver,key,enabled,left,right))
    assert(r.n==1 and rawequal(r[1],receiver))
end
fail="left"
local ok,err=pcall(fn,receiver,key,true,left,right)
assert(not ok and err==thrown)
fail="store"
ok,err=pcall(fn,receiver,key,false,left,right)
assert(not ok and err==thrown)
print(table.concat(trace,","))
`);
        return execFileSync(vm,["-"+profile.slice(0,2),file],{encoding:"utf8",timeout:5000});
      };
      expect(run(out.source)).toEqual(run(read(kind+".luau").toString()));
    } finally {rmSync(dir,{recursive:true,force:true});}
  }
});
