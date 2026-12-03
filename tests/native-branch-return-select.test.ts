import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { decompile } from "../src/decompile.js";

const read = (file: string) => readFileSync(new URL(`./fixtures/native-branch-return-select/${file}`, import.meta.url));

it("pins native result edges and independent guard returns", () => {
  for (const line of read("sha256.txt").toString().trim().split("\n")) {
    const [sha, file] = line.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});

it.each(["O1g1", "O1g2", "O2g1", "O2g2"])("reconstructs only the shared native return slot in %s", profile => {
  for (const variant of ["select", "guards"]) {
    const result = decompile(read(`${variant}-${profile}.luauc`), { opcodeEncoding: "official" });
    if (!result.ok) throw Error("decompilation failed");
    expect(result.validation).toEqual([]);
    expect(result.source.includes("return if ")).toBe(variant === "select");
    const vm = process.env.LUVEX_NATIVE_LUAU;
    if (!vm) continue;
    const dir = mkdtempSync(join(tmpdir(), "luvex-native-return-select-"));
    try {
      const run = (src: string) => {
        const file = join(dir, "test.luau");
        writeFileSync(file, `
local calls, thrown = {}, {}
local fail
local meta = {__eq=function(left,right)
    table.insert(calls,"eq")
    if fail == "eq" then error(thrown,0) end
    return left.label == right.label
end}
local a = setmetatable({label=1},meta)
local b = setmetatable({label=1},meta)
local env = {
    frozen=function()
        table.insert(calls,"frozen")
        if fail == "frozen" then error(thrown,0) end
        return false
    end,
    meta=function()
        table.insert(calls,"meta")
        if fail == "meta" then error(thrown,0) end
        return meta
    end,
}
local chunk=assert(loadstring(${JSON.stringify(src)}))
setfenv(chunk,env)
local f=chunk()
for _,input in ipairs({
    {a,b,false,false}, {0/0,0/0,false,false}, {a,b,true,true},
    {a,b,1,false}, {a,b,1,1}, {a,b,nil,nil}, {a,b,nil,false},
}) do
    local packet=table.pack(f(input[1],input[2],input[3],input[4]))
    assert(packet.n==1)
    table.insert(calls,tostring(packet[1]))
end
fail="eq"
local ok,err=pcall(f,a,b,false,false)
assert(not ok and err==thrown)
for _,where in ipairs({"frozen","meta"}) do
    fail=where
    local passed,why=pcall(f,a,b,1,false)
    assert(not passed and why==thrown)
end
print(table.concat(calls,","))
`);
        return execFileSync(vm, ["-O0", file], { encoding: "utf8", timeout: 5000 });
      };
      expect(run(result.source)).toBe(run(read(variant + ".luau").toString()));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
