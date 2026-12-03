import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { decompile } from "../src/decompile.js";
import { decodeBytecode } from "../src/decode/Decoder.js";

const read = (file: string) => readFileSync(new URL(`./fixtures/zero-width-debug/${file}`, import.meta.url));

it("pins dead initializer declaration metadata without a live read", () => {
  for (const line of read("sha256.txt").toString().trim().split("\n")) {
    const [sha, file] = line.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
  for (const [artifact, name] of [["import-O1g2.luauc", "hub"], ["O1g2.luauc", "_Opaque"]] as const) {
    const { module } = decodeBytecode(read(artifact), { opcodeEncoding: "official" });
    const p = module.prototypes[module.mainProtoId]!;
    const label = p.locals.find(local => local.name === name);
    expect(label).toBeDefined();
    expect(label?.startPc).toBe(label?.endPc);
    const output = decompile(read(artifact), { opcodeEncoding: "official" });
    expect(output.ok && output.source).toContain(`local ${name} = `);
  }
});

it.each(["O1g1", "O1g2", "O2g1", "O2g2"])("preserves the call before physical register reuse in %s", profile => {
  const result = decompile(read(profile + ".luauc"), { opcodeEncoding: "official" });
  if (!result.ok) throw Error("decompilation failed");
  expect(result.validation).toEqual([]);
  if (profile.endsWith("g2")) {
    expect(result.source).toContain("local hub = Services.Bridge");
    expect(result.source).toContain('local _Opaque = Pulse("one")');
  } else {
    expect(result.source).not.toMatch(/\b(?:hub|_Opaque)\b/);
  }
  expect(result.source).toMatch(/^Pulse\("two"\)$/m);
  const vm = process.env.LUVEX_NATIVE_LUAU;
  if (!vm) return;
  const dir = mkdtempSync(join(tmpdir(), "luvex-dead-debug-"));
  try {
    const run = (src: string) => {
      const file = join(dir, "test.luau");
      writeFileSync(file, `
local calls, thrown = {}, {}
local fail
local env = {
    Pulse = function(where)
        table.insert(calls,where)
        if fail == where then error(thrown,0) end
        return nil, where, nil
    end,
    Services = setmetatable({}, {__index=function(_,key)
        table.insert(calls,key)
        if fail == key then error(thrown,0) end
        return {}
    end}),
}
local function load()
    local chunk = assert(loadstring(${JSON.stringify(src)}))
    setfenv(chunk,env)
    return chunk()
end
for _,failure in ipairs({"Bridge","two","one"}) do
    fail=failure
    local ok,err=pcall(load)
    assert(not ok and err==thrown)
end
fail=nil
local r=table.pack(load()())
assert(r.n == 3 and r[1] == nil and r[2] == "three" and r[3] == nil)
print(table.concat(calls,","))
`);
      return execFileSync(vm, ["-O0", file], { encoding: "utf8", timeout: 5000 });
    };
    expect(run(result.source)).toBe(run(read("declarations.luau").toString()));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
