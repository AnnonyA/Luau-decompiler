import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/native-open-call-packets/${name}`, import.meta.url));
const profiles = ["O0g1", "O0g2", "O1g1", "O1g2", "O2g1", "O2g2"];
it.each(profiles)("inlines the fixed prefix but forwards every value from the native open tail in %s", profile => {
  for (const kind of ["method", "spread"]) {
    const fileName = `${kind}-${profile}.luauc`, bytes = fixture(fileName);
    const pinned = fixture("sha256.txt").toString().split("\n").find(line => line.endsWith(fileName))!;
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(pinned.split("  ")[0]);
    const result = decompile(bytes, { opcodeEncoding: "official" });
    if (!result.ok) throw Error(result.error);
    expect(result.validation).toEqual([]);
    expect(result.source).toMatch(/\("(?:method|spread)", \w+:greet\(\), \w+\.greet == \w+\.greet, .*getmetatable/);
    const vm = process.env.LUVEX_NATIVE_LUAU;
    if (!vm) continue;
    const prefix = `
local trace = {}
local thrown = {}
local reject = false
local eq = {__eq = function(a,b)
  table.insert(trace, "equal:" .. a.id .. b.id)
  if reject then error(thrown) end
  return true
end}
local left = setmetatable({id = "L"}, eq)
local right = setmetatable({id = "R"}, eq)
local base = {
  greet = right,
  tail = function()
    table.insert(trace, "tail")
    return nil, 7, nil
  end,
}
local child
local seen = 0
base.__index = function(actual, k)
  assert(actual == child and k == "greet")
  seen += 1
  table.insert(trace, "lookup:" .. tostring(seen))
  if seen == 1 then
    return function(self)
      assert(self == child)
      table.insert(trace, "invoke")
      return "result", "unused", nil
    end
  end
  return left
end
child = setmetatable({}, base)
local builtin = getmetatable
local function getmetatable(value)
  table.insert(trace, "meta")
  return builtin(value)
end
local function out(...)
  local p = table.pack(...)
  assert(p[2] == "result" and p[3] == true and p[4] == true)
  if p[1] == "method" then
    assert(p.n == 7 and p[5] == nil and p[6] == 7 and p[7] == nil)
  else
    assert(p.n == 9 and p[5] == child and p[6] == base and p[7] == nil and p[8] == 7 and p[9] == nil)
  end
  table.insert(trace, "out:" .. tostring(p.n))
end
local function run(...)
`;
    const suffix = `
end
print(pcall(run, child, base, nil, 7, nil), table.concat(trace,","))
trace = {}; seen = 0; reject = true
local ok, err = pcall(run, child, base, nil, 7, nil)
print(ok, err == thrown, table.concat(trace,","))
`;
    const expected = "true\tlookup:1,invoke,lookup:2,equal:LR,meta," +
      (kind === "method" ? "tail,out:7" : "out:9") + "\nfalse\ttrue\tlookup:1,invoke,lookup:2,equal:LR\n";
    const dir = mkdtempSync(join(tmpdir(), "luvex-native-open-call-"));
    try {
      const file = join(dir, "test.luau");
      for (const source of [fixture(`${kind}.luau`).toString(), result.source]) {
        writeFileSync(file, prefix + source + suffix);
        for (const opt of ["-O0", "-O1", "-O2"])
          expect(execFileSync(vm, [opt, file], {encoding: "utf8", timeout: 7000})).toBe(expected);
      }
    } finally { rmSync(dir, {recursive: true, force: true}); }
  }
});
