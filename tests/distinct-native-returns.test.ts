import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { decompile } from "../src/decompile.js";

const read = (name: string) => readFileSync(new URL(`./fixtures/distinct-native-returns/${name}`, import.meta.url));
it("pins branch returns and a common result compiled at all three levels", () => {
  for (const line of read("sha256.txt").toString().trim().split("\n")) {
    const [hash, file] = line.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(hash);
  }
});
it.each(["O0g2","O1g2","O2g2"])("only coalesces the common result in %s", profile => {
  for (const variant of ["choice","returns"]) {
    const output = decompile(read(`${variant}-${profile}.luauc`), { opcodeEncoding: "official" });
    if (!output.ok) throw Error("decompilation failed");
    expect(output.validation).toEqual([]);
    if (variant === "returns") {
      expect(output.source).not.toContain("return if");
      expect(output.source).toMatch(/return a\b[\s\S]*return b\b[\s\S]*return c\b/);
    } else expect(output.source).toContain("return if");
    const vm = process.env.LUVEX_NATIVE_LUAU;
    if (!vm) continue;
    const dir = mkdtempSync(join(tmpdir(), "luvex-distinct-native-return-"));
    try {
      const file = join(dir,"run.luau");
      writeFileSync(file,`
local selector=assert(loadstring(${JSON.stringify(output.source)}))()
local a,b,c = {},{},{}
assert(selector(false,a,b,c)==a)
assert(selector(true,a,b,c)==b)
assert(selector(nil,a,b,c)==c)
local result = table.pack(selector(nil,a,b,nil))
assert(result.n==1 and result[1]==nil)
`);
      execFileSync(vm,["-O0",file],{timeout:5000});
    } finally {
      rmSync(dir,{recursive:true,force:true});
    }
  }
});
