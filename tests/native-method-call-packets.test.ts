import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/native-method-call-packets/${name}`, import.meta.url));
const profiles = ["O0g1", "O0g2", "O1g1", "O1g2", "O2g1", "O2g2"];
it("pins the method/comparison call packets and named control", () => {
  for (const row of fixture("sha256.txt").toString().trim().split("\n")) {
    const [sha, name] = row.split("  ");
    expect(createHash("sha256").update(fixture(name!)).digest("hex")).toBe(sha);
  }
  const named = decompile(fixture("named-O0g2.luauc"), { opcodeEncoding: "official" });
  if (!named.ok) throw Error(named.error);
  expect(named.source).toMatch(/\blocal \w+ = \w+:greet\(\)/);
  expect(named.source).toMatch(/\blocal match = \w+\.greet == \w+\.greet/);
});

it.each(profiles)("recovers method and comparison arguments with exact evaluation in %s", profile => {
  const result = decompile(fixture(`compact-${profile}.luauc`), { opcodeEncoding: "official" });
  if (!result.ok) throw Error(result.error);
  expect(result.validation).toEqual([]);
  expect(result.source).toMatch(/\("report", \w+:greet\(\), \w+\.greet == \w+\.greet, .*getmetatable/);
  const vm = process.env.LUVEX_NATIVE_LUAU;
  if (!vm) return;
  const prefix = `
local trace = {}
local thrown = {}
local fail = false
local looked = 0
local child, base
local eq = {__eq = function(a, b)
  table.insert(trace, "eq:" .. a.data .. b.data)
  if fail then error(thrown) end
  return true
end}
local left = setmetatable({data = "L"}, eq)
local right = setmetatable({data = "R"}, eq)
local function method(self)
  assert(self == child)
  table.insert(trace, "invoke")
  return "greet", nil, 3
end
base = setmetatable({__index = function(_, key)
  table.insert(trace, "child:" .. key)
  looked += 1
  if looked == 1 then return method end
  return left
end}, {__index = function(_, key)
  table.insert(trace, "base:" .. key)
  return right
end})
child = setmetatable({}, base)
local nativeGet = getmetatable
local function getmetatable(value)
  table.insert(trace, "meta")
  return nativeGet(value)
end
local function out(...)
  assert(select("#", ...) == 4)
  table.insert(trace, tostring(select(2, ...)) .. ":" .. tostring(select(3, ...)) .. ":" .. tostring(select(4, ...)))
end
local function run(...)
`;
  const suffix = `
end
print(pcall(run, child, base), table.concat(trace, ","))
trace = {}
looked = 0
fail = true
local ok, err = pcall(run, child, base)
print(ok, err == thrown, table.concat(trace, ","))
`;
  const dir = mkdtempSync(join(tmpdir(), "luvex-method-packet-native-"));
  try {
    const file = join(dir, "run.luau");
    for (const source of [fixture("compact.luau").toString(), result.source]) {
      writeFileSync(file, prefix + source + suffix);
      for (const opt of ["-O0", "-O1", "-O2"])
        expect(execFileSync(vm, [opt, file], { encoding: "utf8", timeout: 7000 })).toBe(
          "true\tchild:greet,invoke,child:greet,base:greet,eq:LR,meta,greet:true:true\n" +
          "false\ttrue\tchild:greet,invoke,child:greet,base:greet,eq:LR\n");
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
