import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { decompile } from "../src/decompile.js";

const read = (name: string) => readFileSync(new URL(`./fixtures/native-meta-arguments/${name}`, import.meta.url));
it("pins distinct anonymous argument and named metatable artifacts", () => {
  for (const line of read("sha256.txt").toString().trim().split("\n")) {
    const [hash, file] = line.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(hash);
  }
});
it.each(["O1g2","O2g2"])("recovers only native unnamed table arguments in %s",profile => {
  for (const kind of ["direct","named"]) {
    const out = decompile(read(`${kind}-${profile}.luauc`),{opcodeEncoding:"official"});
    if (!out.ok) throw Error("decompilation failed");
    expect(out.validation).toEqual([]);
    expect(out.source.includes("setmetatable({")).toBe(kind === "direct");
    if (kind === "named") expect(out.source).toContain("local result = ");
    const vm = process.env.LUVEX_NATIVE_LUAU;
    if (!vm) continue;
    const dir = mkdtempSync(join(tmpdir(),"luvex-native-meta-arguments-"));
    try {
      const file=join(dir,"test.luau");
      writeFileSync(file,`
local lookup, thrown = {}, {}
local fail
local env = setmetatable({}, {__index=function(_,key)
    table.insert(lookup,key)
    if key == "setmetatable" then
        return function(obj,mt)
            assert(type(obj.label) == "string" and type(mt.__call) == "function")
            table.insert(lookup, obj.label)
            if fail then error(thrown,0) end
            return setmetatable(obj,mt)
        end
    end
    return getfenv()[key]
end})
local code=assert(loadstring(${JSON.stringify(out.source)}))
setfenv(code,env)
local make=code()
local callback=function(self,label,...)
    assert(self.label==label)
    local got=table.pack(...)
    assert(got.n==3 and got[1]==nil and got[2]==9 and got[3]==nil)
    return nil,self,label,nil
end
local a,b=make("one",callback),make("two",callback)
assert(not rawequal(a,b) and not rawequal(getmetatable(a).__call,getmetatable(b).__call))
local pack=table.pack(a(nil,9,nil))
assert(pack.n==4 and pack[1]==nil and pack[2]==a and pack[3]=="one" and pack[4]==nil)
fail=true
local ok,err=pcall(make,"three",callback)
assert(not ok and err==thrown)
assert(table.concat(lookup,",")=="setmetatable,one,setmetatable,two,setmetatable,three")
`);
      execFileSync(vm,["-"+profile.slice(0,2),file],{timeout:5000});
    } finally {
      rmSync(dir,{recursive:true,force:true});
    }
  }
});
