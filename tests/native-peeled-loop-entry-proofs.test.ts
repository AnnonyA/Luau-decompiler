import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.ts";

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("preserves the repeat and numeric loop exits in the frozen stock case", () => {
  const fixture = new URL("./fixtures/peeled-loop-entry-proofs/", import.meta.url);
  const bytes = readFileSync(new URL("loops.luauc", fixture));
  const expected = Buffer.from(readFileSync(new URL("loops.stdout.hex", fixture), "utf8").trim(), "hex");
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    "54ce4e759193bf23eb08f1417c0948f63440ef53eae1977a46d183b8de7ac80b");
  const result=decompile(bytes);
  if (!result.ok) throw new Error(result.error);
  const dir=mkdtempSync(join(tmpdir(),"luvex-peeled-loop-entries-"));
  try {
    const path=join(dir,"rebuilt.luau");
    writeFileSync(path,result.source);
    expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!,[path],{timeout:10000})).toEqual(expected);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
