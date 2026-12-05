import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/native-split-call-scratch/${name}`, import.meta.url));
const profiles = ["O0g1", "O0g2", "O1g1", "O1g2", "O2g1", "O2g2"];
it.each(profiles)("splits a native temporary only at its later independent write in %s", profile => {
  const fileName = `split-${profile}.luauc`, input = fixture(fileName);
  const pinned = fixture("sha256.txt").toString().split("\n").find(line => line.endsWith(fileName))!;
  expect(createHash("sha256").update(input).digest("hex")).toBe(pinned.split("  ")[0]);
  const result = decompile(input, { opcodeEncoding: "official" });
  if (!result.ok) throw Error(result.error);
  expect(result.validation).toEqual([]);
  expect(result.source).toMatch(/\("first", \w+\.left == \w+\.right, .*getmetatable/);
  const vm = process.env.LUVEX_NATIVE_LUAU;
  if (!vm) return;
  const prefix = `
local trace = {}
local eq = {__eq = function(l,r)
  table.insert(trace, "eq:" .. l.id .. r.id)
  return true
end}
local values = {
  left = setmetatable({id = "L"}, eq), right = setmetatable({id = "R"}, eq),
  one = function() table.insert(trace, "one()"); return 7, nil, "extra" end,
  two = function() table.insert(trace, "two()"); return nil, "extra", nil end
}
local mt = {__index = function(_, key)
  table.insert(trace, "get:" .. key)
  return values[key]
end}
local box = setmetatable({}, mt)
local native = getmetatable
local function getmetatable(x) table.insert(trace,"meta"); return native(x) end
local function out(...)
  local tag,a,b,c = ...
  table.insert(trace, tag .. ":" .. select("#",...) .. ":" ..
    tostring(a) .. ":" .. tostring(b) .. ":" .. tostring(c))
end
local function run(...)
`;
  const suffix = "\nend\nrun(box,mt)\nprint(table.concat(trace, ','))\n";
  const expected = "get:left,get:right,eq:LR,meta,first:3:true:true:nil," +
    "get:one,one(),get:left,get:right,eq:LR,get:two,two(),second:4:7:false:nil\n";
  const dir = mkdtempSync(join(tmpdir(), "luvex-native-split-scratch-"));
  try {
    const file = join(dir, "run.luau");
    for (const source of [fixture("split.luau").toString(), result.source]) {
      writeFileSync(file, prefix + source + suffix);
      for (const opt of ["-O0", "-O1", "-O2"])
        expect(execFileSync(vm, [opt, file], { encoding: "utf8", timeout: 7000 })).toBe(expected);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
