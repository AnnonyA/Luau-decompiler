import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.ts";

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("preserves length, continuation, and early returns in the stock scanner", () => {
  const fixture = new URL("./fixtures/mirrored-length-latches/", import.meta.url);
  const bytes = readFileSync(new URL("scopes.luauc", fixture));
  const expected = Buffer.from(readFileSync(new URL("scopes.stdout.hex", fixture), "utf8").trim(), "hex");
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    "d4b9b2e4389064115fa70434a320bf9297504c9ca5754f2b817a53ed1485e589");
  const result=decompile(bytes);
  if (!result.ok) throw new Error(result.error);
  const dir=mkdtempSync(join(tmpdir(),"luvex-mirrored-length-latches-"));
  try {
    const path=join(dir,"rebuilt.luau");
    writeFileSync(path,result.source);
    expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!,[path],{timeout:10000})).toEqual(expected);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
