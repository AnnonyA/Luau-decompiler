import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/native-concat-call-packets/${name}`, import.meta.url));
const profiles = ["O0g1", "O0g2", "O1g1", "O1g2", "O2g1", "O2g2"];
it("uses the exact frozen native concat packets", () => {
  for (const entry of fixture("sha256.txt").toString().trim().split("\n")) {
    const [sha, file] = entry.split("  ");
    expect(createHash("sha256").update(fixture(file!)).digest("hex")).toBe(sha);
  }
});

it.each(profiles)("preserves callee lookup, concat effects, and fixed vs open tail in %s", profile => {
  for (const kind of ["closed", "open"]) {
    const result = decompile(fixture(`${kind}-${profile}.luauc`), { opcodeEncoding: "official" });
    if (!result.ok) throw Error(result.error);
    expect(result.validation).toEqual([]);
    if (kind === "closed") {
      expect(result.source).toMatch(/\(\w+\.out\)\(\w+\.a \.\. \w+\.b, \w+\.c ~= \w+\.d, /);
      expect(result.source).not.toMatch(/\blocal \w+ = \w+ \.\. \w+\.b/);
    }
    const vm = process.env.LUVEX_NATIVE_LUAU;
    if (!vm) continue;
    const prefix = `
local log = {}
local thrown = {}
local fail = false
local mt = { __concat = function(a, b)
  table.insert(log, "concat:" .. a.text .. b.text)
  if fail then error(thrown) end
  return a.text .. b.text
end }
local data = {
  a = setmetatable({text = "A"}, mt),
  b = setmetatable({text = "B"}, mt),
  c = "C", d = "D",
  e = function() table.insert(log, "invoke:e"); return nil, 7, nil end,
  out = function(...)
    local a,b,c,d,e = ...
    table.insert(log, "out:" .. tostring(select("#", ...)) .. ":" ..
      tostring(a) .. ":" .. tostring(b) .. ":" .. tostring(c) .. ":" ..
      tostring(d) .. ":" .. tostring(e))
  end
}
local root = setmetatable({}, { __index = function(_, k)
  table.insert(log, "get:" .. k)
  return data[k]
end })
local function run(...)
`;
    const suffix = `
end
print(pcall(run, root), table.concat(log, ","))
log = {}
fail = true
local ok, err = pcall(run, root)
print(ok, err == thrown, table.concat(log, ","))
`;
    const dir = mkdtempSync(join(tmpdir(), "luvex-native-concat-packet-"));
    try {
      const file = join(dir, "run.luau");
      const expectedTail = kind === "closed" ? "out:3:AB:true:nil:nil:nil" : "out:5:AB:true:nil:7:nil";
      const expected = "true\tget:out,get:a,get:b,concat:AB,get:c,get:d,get:e,invoke:e," + expectedTail +
        "\nfalse\ttrue\tget:out,get:a,get:b,concat:AB\n";
      for (const source of [fixture(`${kind}.luau`).toString(), result.source]) {
        writeFileSync(file, prefix + source + suffix);
        for (const opt of ["-O0", "-O1", "-O2"])
          expect(execFileSync(vm, [opt, file], { encoding: "utf8", timeout: 7000 })).toBe(expected);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});
