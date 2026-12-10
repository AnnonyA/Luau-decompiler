import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.ts";

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("reconstructs all guarded while entries from identical stock bytes", () => {
  const fixture = new URL("./fixtures/guarded-while-entries/", import.meta.url);
  const bytes = readFileSync(new URL("if-local.luauc", fixture));
  const expected = Buffer.from(readFileSync(new URL("if-local.stdout.hex", fixture), "utf8").trim(), "hex");
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    "97faff78368edb2e74c29f24abf88e6035ba06592ba0dd7a1edc39a15804444a");
  const result = decompile(bytes);
  if (!result.ok) throw new Error(result.error);
  const folder = mkdtempSync(join(tmpdir(), "luvex-guarded-while-entries-"));
  try {
    const path = join(folder, "rebuilt.luau");
    writeFileSync(path, result.source);
    expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!, [path], { timeout: 10000 })).toEqual(expected);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
