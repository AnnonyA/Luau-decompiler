import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.js";

const read = (name: string) => readFileSync(new URL(`./fixtures/native-metatable-packet/${name}`, import.meta.url));
it("pins the captured callback packet and its order and effect controls", () => {
  for (const row of read("sha256.txt").toString().trim().split("\n")) {
    const [sha, name] = row.split("  ");
    expect(createHash("sha256").update(read(name!)).digest("hex")).toBe(sha);
  }
});

it.each(["O0g1", "O0g2"])("rebuilds only the exact callback packet in %s", profile => {
  for (const kind of ["packet", "early", "effect"]) {
    const result = decompile(read(`${kind}-${profile}.luauc`), {opcodeEncoding: "official"});
    if (!result.ok) throw Error(result.error);
    expect(result.validation).toEqual([]);
    if (kind === "packet") {
      expect(result.source).toMatch(/\(setmetatable\)\(\{\}, \{\s+__index = function[\s\S]*__newindex = function/);
      expect(result.source).not.toMatch(/local \w+ = setmetatable/);
    } else if (kind === "early") {
      expect(result.source).toContain("local function __newindex");
      expect(result.source).not.toContain("(setmetatable)({}, {");
      if (profile === "O0g2") expect(result.source).toContain("local saved = setmetatable");
    } else {
      expect(result.source).toContain("local function __newindex");
      expect(result.source).toMatch(/__index = getReader\(\)/);
    }
    const vm = process.env.LUVEX_NATIVE_LUAU;
    if (!vm) continue;
    const dir = mkdtempSync(join(tmpdir(), "luvex-meta-packet-"));
    try {
      function run(src: string) {
        const file = join(dir, "native.luau");
        writeFileSync(file, `
local trace, thrown = {}, {}
local rejectLookup, rejectField
local function event(v) trace[#trace+1] = v end
local base = getfenv()
local env = setmetatable({}, {__index = function(_, key)
    if key == "setmetatable" then
        event("lookup")
        if rejectLookup then error(thrown, 0) end
        return function(obj, mt)
            event("invoke:" .. debug.info(mt.__index, "n") .. ":" .. debug.info(mt.__newindex, "n"))
            local order = {}
            for k in pairs(mt) do order[#order+1] = k end
            event(table.concat(order, ","))
            assert(next(obj) == nil)
            return setmetatable(obj, mt)
        end
    end
    if key == "getReader" then
        return function()
            event("field")
            if rejectField then error(thrown, 0) end
            return function(_, k) return "missing:" .. tostring(k) end
        end
    end
    return base[key]
end})
local loaded = assert(loadstring(${JSON.stringify(src)}))
setfenv(loaded, env)
local make = loaded()
local a, h, sa = make(true)
local b, _, sb = make(true)
assert(not rawequal(a,b) and not rawequal(sa,sb) and h == nil)
assert(not rawequal(getmetatable(a).__newindex,getmetatable(b).__newindex))
assert(table.pack(make(false)).n == 4)
a.x = 12
b.x = 21
assert(sa.x == 12 and sb.x == 21 and a.x == "missing:x")
rejectLookup = true
local ok, why = pcall(make, false)
assert(not ok and why == thrown)
rejectLookup = false
if ${kind === "effect"} then
    rejectField = true
    local ok, why = pcall(make, false)
    assert(not ok and why == thrown)
end
print(table.concat(trace,";"))
`);
        return execFileSync(vm, ["-O0", file], {encoding:"utf8", timeout:5000});
      }
      expect(run(result.source)).toEqual(run(read(`${kind}.luau`).toString()));
    } finally {
      rmSync(dir, {recursive:true, force:true});
    }
  }
});
