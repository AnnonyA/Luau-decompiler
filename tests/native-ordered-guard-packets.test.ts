import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/native-ordered-guard-packets/${name}`, import.meta.url));
const profiles = ["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"];
it.each(profiles)("preserves native comparison order and retains used snapshots in %s", profile => {
  for (const kind of ["inline", "indexed", "named"]) {
    const name = `${kind}-${profile}.luauc`, bytes = fixture(name);
    const pinned = fixture("sha256.txt").toString().split("\n").find(line => line.endsWith(name))!;
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(pinned.split("  ")[0]);
    const result = decompile(bytes,{opcodeEncoding:"official"});
    if (!result.ok) throw Error(result.error);
    expect(result.validation).toEqual([]);
    if (kind === "inline") expect(result.source).toMatch(/if [^\n]*\("left"\) > [^\n]*\("right"\) then/);
    else if (kind === "indexed") expect(result.source).toMatch(/if [^\n]*\("left"\) > \w+\.right then/);
    else expect(result.source).toMatch(/local \w+ = make\("left"\)/);
    const vm = process.env.LUVEX_NATIVE_LUAU;
    if (!vm) continue;
    const prefix = `
local trace = {}
local rejected = {}
local fail = false
local mt = {
  __lt = function(a,b)
    table.insert(trace,"lt:" .. a.tag .. ":" .. b.tag)
    if fail then error(rejected) end
    return true
  end,
  __le = function(a,b)
    table.insert(trace,"le:" .. a.tag .. ":" .. b.tag)
    return false
  end,
}
local function make(tag)
  table.insert(trace,tag)
  return setmetatable({tag = tag}, mt), "ignored", nil
end
local function report(tag) table.insert(trace,"then:" .. tag) end
local box = setmetatable({}, {__index = function(_, key)
  assert(key == "right")
  return make("right")
end})
local function run(...)
`;
    const suffix = `
end
run(box)
print(table.concat(trace,","))
trace = {}; fail = true
local ok, why = pcall(run, box)
print(ok, why == rejected, table.concat(trace,","))
`;
    const expected = (kind !== "named"
      ? "left,right,lt:right:left,then:arm,left,right,le:right:left,then:negated"
      : "left,right,lt:right:left,then:left") + "\nfalse\ttrue\tleft,right,lt:right:left\n";
    const dir = mkdtempSync(join(tmpdir(),"luvex-native-order-guard-"));
    try {
      const file = join(dir,"test.luau");
      for (const source of [fixture(`${kind}.luau`).toString(),result.source]) {
        writeFileSync(file,prefix+source+suffix);
        for (const opt of ["-O0","-O1","-O2"])
          expect(execFileSync(vm,[opt,file],{encoding:"utf8",timeout:7000})).toBe(expected);
      }
    } finally { rmSync(dir,{recursive:true,force:true}); }
  }
});
