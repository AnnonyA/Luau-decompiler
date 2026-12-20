import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const fixture = (name: string) => new URL("./fixtures/pending-record-global-order/" + name, import.meta.url);
const profiles = [0, 1, 2] as const;
const rebuilt = (opt: number) => {
  const r = decompile(readFileSync(fixture(`O${opt}g1.luauc`)));
  if (!r.ok) throw new Error(r.error);
  expect(r.validation).toEqual([]);
  return r.source;
};
it.each(profiles)("preserves the relative order of bare global reads in either native layout at O%i", opt => {
  const text = rebuilt(opt);
  for (const [fn, order] of [["late", ["source", "sink"]], ["early", ["sink", "source"]]] as const) {
    const body = text.match(new RegExp("local function " + fn + "\\(\\)\\n([\\s\\S]*?)\\nend"))?.[1];
    expect(body?.match(/\b(?:source|sink)\b/g)).toEqual(order);
  }
});
it.skipIf(!process.env.LUVEX_NATIVE_LUAU).each(profiles)("round-trips the values and __index trace at O%i", opt => {
  const dir = mkdtempSync(join(tmpdir(), "luvex-deferred-globals-"));
  try {
    const input = join(dir, "input.luau"), output = join(dir, "output.luau");
    writeFileSync(input, readFileSync(fixture("source.luau")));
    writeFileSync(output, rebuilt(opt));
    const run = (file: string) => execFileSync(process.env.LUVEX_NATIVE_LUAU!, ["-O" + opt, file], {encoding:"utf8", timeout:10000});
    const expected = "source,sink,project,project,1:1\nsink,source,project,project,2:2\n";
    expect(run(input)).toBe(expected);
    expect(run(output)).toBe(expected);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
