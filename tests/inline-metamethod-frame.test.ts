import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {readFileSync, mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.ts";

const fixture = (name:string):Buffer => readFileSync(new URL(`fixtures/inline-metamethod-frame/${name}`,import.meta.url));
const native = process.env.LUVEX_NATIVE_LUAU;
const profiles = [0,1,2].flatMap(level => [1,2].map(debug=>({level,debug})));

it("pins the exact native compiler inputs behind the metamethod frame witness", () => {
  for (const line of fixture("sha256.txt").toString().trim().split("\n")) {
    const [digest, name] = line.split("  ");
    expect(createHash("sha256").update(fixture(name!)).digest("hex")).toBe(digest);
  }
});

it.runIf(!!native).each(profiles)("retains the observable original inline boundary at O$level g$debug", ({level,debug}) => {
  const result = decompile(fixture(`O${level}g${debug}.luauc`),{opcodeEncoding:"official"});
  if (!result.ok) throw new Error(result.error);
  expect(result.validation).toEqual([]);
  const dir = mkdtempSync(join(tmpdir(),"luvex-inline-frame-"));
  try {
    for (const [name, bytes] of [["original.luau",fixture("subject.luau")],["rebuilt.luau",result.source]] as const)
      writeFileSync(join(dir,name),bytes);
    const run = (name:string) => execFileSync(native!,[`-O${level}`,`-g${debug}`,join(dir,name)],
      {encoding:"utf8",timeout:5000}).trim();
    const original = run("original.luau");
    expect(original).toBe(level===2 ? "31\tconsume" : "31\tproject");
    expect(run("rebuilt.luau")).toBe(original);
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
});
