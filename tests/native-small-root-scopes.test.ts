import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.js";

const read = (file: string) => readFileSync(new URL("./fixtures/native-small-root-scopes/" + file, import.meta.url));

it("pins the exact inputs for both native capture layouts", () => {
  for (const row of read("sha256.txt").toString().trim().split("\n")) {
    const [sha, file] = row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});

it.each(["O0g2", "O1g2", "O2g2"])("recovers small native scopes without splitting one shared cell on %s", (profile) => {
  for (const mode of ["separate", "spanning"] as const) {
    const result = decompile(read(mode + "-" + profile + ".luauc"), { opcodeEncoding: "official" });
    if (!result.ok) throw new Error(result.error);
    expect(result.ast.body.statements.filter(statement => statement.kind === "do")).toHaveLength(mode === "separate" ? 2 : 0);
    if (!process.env.LUVEX_NATIVE_LUAU) continue;
    const dir = mkdtempSync(join(tmpdir(), "luvex-small-root-"));
    try {
      const file = join(dir, "test.luau");
      const run = (source: string) => {
        writeFileSync(file, `
local saved = {}
local env = setmetatable({}, { __index = getfenv() })
env.emit = function(fn) table.insert(saved, fn); print("emit", #saved) end
env.mark = function(tag) print(tag) end
local fn = assert(loadstring(${JSON.stringify(source)}))
setfenv(fn, env)()
assert(saved[1] ~= saved[2])
for i, delta in {3, 7, 11} do
    local pack = table.pack(saved[i % 2 + 1](delta))
    print(pack.n, pack[1], pack[2], pack[3])
end
`);
        return execFileSync(process.env.LUVEX_NATIVE_LUAU!, ["-" + profile.slice(0, 2), file], { encoding: "utf8", timeout: 7000 });
      };
      const expected = run(read(mode + ".luau").toString());
      expect(expected).toContain("3\t23\tnil\tsecond\n");
      expect(expected).toContain(mode === "separate" ? "3\t17\tnil\tfirst\n" : "3\t30\tnil\tfirst\n");
      expect(run(result.source)).toBe(expected);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
