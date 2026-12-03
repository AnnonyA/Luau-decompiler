import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { decompile } from "../src/decompile.js";

const read = (file: string) => readFileSync(new URL(`./fixtures/native-assert-arguments/${file}`, import.meta.url));

it("pins native builtin fallback packets and real declared locals", () => {
  for (const line of read("sha256.txt").toString().trim().split("\n")) {
    const [sha, file] = line.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});

it.each(["O1g2", "O2g2"])("only folds private assertion scratch across native fallback packets in %s", profile => {
  for (const variant of ["inline", "declared"]) {
    const result = decompile(read(`${variant}-${profile}.luauc`), { opcodeEncoding: "official" });
    if (!result.ok) throw Error("decompilation failed");
    expect(result.validation).toEqual([]);
    if (variant === "inline") expect(result.source.match(/assert\(type\(/g)).toHaveLength(2);
    else expect(result.source).toMatch(/local valid = type\(\w+\) == "string"\s+assert\(valid, "first"\)/);
    const vm = process.env.LUVEX_NATIVE_LUAU;
    if (!vm) continue;
    const dir = mkdtempSync(join(tmpdir(), "luvex-native-assert-args-"));
    try {
      const run = (src: string) => {
        const file = join(dir, "test.luau");
        writeFileSync(file, `
local trace, thrown = {}, {}
local replace, fail
local function first(value)
    table.insert(trace, "type.original")
    replace = true
    if fail == 1 then error(thrown,0) end
    return type(value)
end
local env = setmetatable({}, {__index=function(_, key)
    table.insert(trace, "lookup:"..key)
    if key == "type" then return first end
    if key == "assert" then
        local afterType = replace
        return function(ok,msg)
            table.insert(trace, msg..":"..tostring(afterType)..":"..tostring(ok))
            if fail == 2 then error(thrown,0) end
        end
    end
    return getfenv()[key]
end})
local code=assert(loadstring(${JSON.stringify(src)}))
setfenv(code,env)
local checked=code()
local f=function() end
local pack=table.pack(checked("yes", f))
assert(pack.n == 4 and pack[1] == nil and pack[2] == "yes" and pack[3] == f and pack[4] == nil)
fail=1
local ok, err=pcall(checked,"yes",f)
assert(not ok and err==thrown)
fail=2
ok,err=pcall(checked,"yes",f)
assert(not ok and err==thrown)
print(table.concat(trace,","))
`);
        return execFileSync(vm, ["-" + profile.slice(0,2), file], { encoding: "utf8", timeout: 5000 });
      };
      expect(run(result.source)).toBe(run(read(variant + ".luau").toString()));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
