import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.ts";

const read = (name: string) => readFileSync(new URL(`./fixtures/direct-captured-loop-exit/${name}`, import.meta.url));
const hashes = {
  "stock-captured-numeric-entry": "1957bfcfb84efaf0167fbdaac10567f0c87afeaabcc9110f5cad649870b0c83b",
  "stock-captured-entry": "a7ec64867cd68247121f38351fd47d4582422d8a3c811e90bec16be69d0d2f03",
  "live-cell": "1f9d9134506d7331f1adb13d28d1aa0ed3bb5f3b770e4933bd8beec8c7958825",
  "distinct-result": "5260559843940c6baf7cf818d6754a201f9ec5c29583c796b601d73cdc36a8e2",
  "read-after-update": "cfbbb20fec92ac2f082daf07188c80607bbc921ef99b891392514605d29f24ea",
} as const;
const rebuilt = (name: keyof typeof hashes) => {
  const bytes = read(`${name}.luauc`);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(hashes[name]);
  const result = decompile(bytes);
  if (!result.ok) throw new Error(result.error);
  return result.source;
};

it("updates the shared open cell inside the successful iteration", () => {
  expect(rebuilt("live-cell")).toMatch(/\b(\w+) \+= 1000\s+break\b/);
});

it.each(["distinct-result", "read-after-update"] as const)("does not absorb %s into the closing edge", name => {
  const output = rebuilt(name);
  expect(output).not.toMatch(/\b(\w+) \+= 1000\s+break\b/);
  expect(output).toMatch(/until[^\n]*\n[^\n]*\+ 1000/);
});

it.skipIf(!process.env.LUVEX_NATIVE_LUAU).each(["live-cell", "distinct-result", "stock-captured-entry", "stock-captured-numeric-entry"] as const)("matches native output for %s", name => {
  const directory = mkdtempSync(join(tmpdir(), "luvex-direct-captured-loop-exit-"));
  try {
    const source = join(directory, "rebuilt.luau");
    writeFileSync(source, rebuilt(name));
    expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!, [source], { timeout: 10000 })).toEqual(read(`${name}.stdout`));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
