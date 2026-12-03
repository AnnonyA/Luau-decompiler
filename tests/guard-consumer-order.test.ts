import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {readFileSync, mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.ts";

const fixture = (name:string):Buffer => readFileSync(new URL(`fixtures/guard-consumer-order/${name}`,import.meta.url));
const native = process.env.LUVEX_NATIVE_LUAU;

it("pins the exact consumer-order fixtures from the native compiler", () => {
  for (const line of fixture("sha256.txt").toString().trim().split("\n")) {
    const [digest, name] = line.split("  ");
    expect(createHash("sha256").update(fixture(name!)).digest("hex")).toBe(digest);
  }
});

it.runIf(!!native).each([0,1,2])("preserves effectful consumer lookup after both guard predicates at O%s", level => {
  const result = decompile(fixture(`O${level}g2.luauc`),{opcodeEncoding:"official"});
  if (!result.ok) throw new Error(result.error);
  expect(result.validation).toEqual([]);
  expect(result.source).toMatch(/local \w+ = first\(\) ~= 1 or second\(\) == 1 and produce\(\)/);
  const path = mkdtempSync(join(tmpdir(),"luvex-guard-order-"));
  try {
    writeFileSync(join(path,"run.luau"),fixture("run.luau"));
    writeFileSync(join(path,"original.luau"),fixture("original.luau"));
    writeFileSync(join(path,"rebuilt.luau"),result.source);
    const out = execFileSync(native!,[`-O${level}`,join(path,"run.luau")],{encoding:"utf8",timeout:5000});
    expect(out.trim().split("\n")).toEqual([
      "first,consumer lookup,consume:true",
      "first,second,consumer lookup,consume:false",
      "first,second,produce,consumer lookup,consume:nil",
    ]);
  } finally {
    rmSync(path,{recursive:true,force:true});
  }
});
