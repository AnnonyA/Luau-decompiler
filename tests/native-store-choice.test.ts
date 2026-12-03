import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.js";

const read = (file: string) => readFileSync(new URL(`./fixtures/native-store-choice/${file}`, import.meta.url));

it("pins the exact prelude and store artifacts", () => {
  for (const line of read("sha256.txt").toString().trim().split("\n")) {
    const [sha, file] = line.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});

it.each(["O0g2", "O1g2", "O2g2"])("retains the native store branch and the earlier call in %s", profile => {
  for (const variant of ["explicit", "short"] as const) {
    const result = decompile(read(`${variant}-${profile}.luauc`), { opcodeEncoding: "official" });
    if (!result.ok) throw Error("decompilation failed");
    expect(result.validation).toEqual([]);
    expect(result.source).toMatch(variant === "explicit"
      ? /\.Parent = if (\w+) then \1 else fallback/
      : /\.Parent = \w+ or fallback/);
    const vm = process.env.LUVEX_NATIVE_LUAU;
    if (!vm) continue;
    const dir = mkdtempSync(join(tmpdir(), "luvex-store-choice-"));
    try {
      const run = (src: string) => {
        const file = join(dir, "test.luau");
        writeFileSync(file, `
local calls, thrown, originalParent, alternative = {}, {}, {}, {}
local fail, current = nil, nil
local function make()
    table.insert(calls, "make")
    if fail == "make" then error(thrown,0) end
    current = setmetatable({}, {__newindex=function(self,key,value)
        table.insert(calls,key)
        if fail == key then error(thrown,0) end
        rawset(self,key,value)
    end})
    return current
end
local env = setmetatable({SERVER=true, make=make, client=function()
    table.insert(calls,"client")
    return alternative
end}, {__index=function(_,key)
    if key ~= "fallback" then return getfenv()[key] end
    table.insert(calls,"fallback")
    if fail == "fallback" then error(thrown,0) end
    return alternative
end})
local chunk = assert(loadstring(${JSON.stringify(src)}))
setfenv(chunk,env)
local assign = chunk()
assert(assign(originalParent,"one") == current and current.Parent == originalParent and current.Name == "one")
assert(assign(false,"two") == current and current.Parent == alternative and current.Name == "two")
assert(assign(nil,"three") == current and current.Parent == alternative)
for _,where in ipairs({"make","Name","fallback","Parent"}) do
    fail = where
    local ok,err=pcall(assign,false,"four")
    assert(not ok and err==thrown)
end
env.SERVER = false
assert(assign(nil,"client") == alternative)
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
