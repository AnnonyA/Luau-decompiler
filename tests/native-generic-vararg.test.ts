import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { decompile } from "../src/decompile.js";

const read = (name: string) => readFileSync(new URL(`./fixtures/native-generic-vararg/${name}`, import.meta.url));
it("pins the exact table allocation and native iterator packets", () => {
  for (const line of read("sha256.txt").toString().trim().split("\n")) {
    const [sha, file] = line.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g2","O1g2","O2g2"])("only inlines the private vararg iterator packet in %s", profile => {
  for (const kind of ["direct","named"]) {
    const out = decompile(read(`${kind}-${profile}.luauc`),{opcodeEncoding:"official"});
    if (!out.ok) throw Error("decompilation failed");
    expect(out.validation).toEqual([]);
    if (kind === "direct") expect(out.source).toMatch(/local seen = \{\}[\s\S]*local result = \{\}[\s\S]*in ipairs\(\{ \.\.\. \}\) do/);
    else expect(out.source).toMatch(/local iterate = ipairs[\s\S]*in iterate\(\w+\) do/);
    const vm = process.env.LUVEX_NATIVE_LUAU;
    if (!vm) continue;
    const dir=mkdtempSync(join(tmpdir(),"luvex-native-generic-vararg-"));
    try {
      const file=join(dir,"test.luau");
      const run=(src:string)=>{
        writeFileSync(file,`
local trace, thrown={},{}
local fail
local env=setmetatable({}, {__index=function(_,key)
    if key=="ipairs" then
        table.insert(trace,"lookup")
        return function(t)
            table.insert(trace,"iterator:"..tostring(t[1])..":"..tostring(t[2])..":"..tostring(t[3]))
            if fail then error(thrown,0) end
            return ipairs(t)
        end
    end
    return getfenv()[key]
end})
local code=assert(loadstring(${JSON.stringify(src)}))
setfenv(code,env)
local collect=code()
local p=table.pack(collect(4,nil,8))
assert(p.n==3 and p[2]==nil and p[1][1]==4 and p[1][2]==nil and p[3][1]==8 and not rawequal(p[1],p[3]))
fail=true
local ok,reason=pcall(collect,5,nil,9)
assert(not ok and reason==thrown)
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
