import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { decompile } from "../src/decompile.js";

const read = (name: string) => readFileSync(new URL(`./fixtures/native-metatable-fields/${name}`, import.meta.url));
it("pins anonymous native fields and a named-closure control", () => {
  for (const line of read("sha256.txt").toString().trim().split("\n")) {
    const [sha, file] = line.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2"])("keeps native field debug names and dynamic lookup order in %s", profile => {
  for (const kind of ["inline","named"]) {
    const out = decompile(read(`${kind}-${profile}.luauc`),{opcodeEncoding:"official"});
    if (!out.ok) throw Error("decompilation failed");
    expect(out.validation).toEqual([]);
    if (kind==="inline") expect(out.source).toMatch(/__index = function\([\s\S]*__newindex = function\(/);
    else expect(out.source).toMatch(/local function reader[\s\S]*local function writer/);
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if (!vm) continue;
    const dir=mkdtempSync(join(tmpdir(),"luvex-native-meta-fields-"));
    try {
      const file=join(dir,"test.luau");
      const run=(src:string)=>{
        writeFileSync(file,`
local calls, thrown={},{}
local fail
local env=setmetatable({}, {__index=function(_,k)
    if k=="setmetatable" then
        table.insert(calls,"lookup")
        return function(obj,mt)
            table.insert(calls,debug.info(mt.__index,"n")..":"..debug.info(mt.__newindex,"n"))
            if fail then error(thrown,0) end
            return setmetatable(obj,mt)
        end
    end
    return getfenv()[k]
end})
local code=assert(loadstring(${JSON.stringify(src)}))
setfenv(code,env)
local make=code()
local a,b={},{}
assert(rawequal(make(a),a) and rawequal(make(b),b))
assert(not rawequal(getmetatable(a).__index,getmetatable(b).__index))
print(a.missing)
a.extra=8
print(a.written)
fail=true
local ok,why=pcall(make,{})
assert(not ok and why==thrown)
print(table.concat(calls,","))
`);
        return execFileSync(vm,["-O0",file],{encoding:"utf8",timeout:5000});
      };
      expect(run(out.source)).toEqual(run(read(kind+".luau").toString()));
    } finally {
      rmSync(dir,{recursive:true,force:true});
    }
  }
});
