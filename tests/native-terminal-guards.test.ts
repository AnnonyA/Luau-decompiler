import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.js";

const read = (file: string) => readFileSync(new URL(`./fixtures/native-terminal-guards/${file}`, import.meta.url));
it("pins authored nil guards, shared exits and explicit nil returns", () => {
  for (const row of read("sha256.txt").toString().trim().split("\n")) {
    const [sha, file] = row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});

it.each(["O0g1", "O0g2", "O1g1", "O1g2", "O2g1", "O2g2"])("restores only a distinct bare guard at %s", profile => {
  const opts = {opcodeEncoding:"official"} as const;
  const out = decompile(read(profile+".luauc"), opts);
  if (!out.ok) throw new Error(out.error);
  expect(out.validation).toEqual([]);
  expect(out.source).toMatch(/local function guard[^\n]*\n\s+if [^\n]+ == nil then\n\s+return\n/);
  expect(out.source).toMatch(/local function shared[^\n]*\n\s+if [^\n]+ ~= nil then\n/);
  expect(out.source).toMatch(/local function explicitNil[^\n]*\n\s+if [^\n]+ == nil then\n\s+return nil\n/);
  const rawOptions = decompile(read(profile+".luauc"), {...opts,earlyReturn:false});
  if (!rawOptions.ok) throw new Error(rawOptions.error);
  expect(rawOptions.source).toMatch(/local function guard[^\n]*\n\s+if [^\n]+ == nil then\n\s+return\n\s+else\n/);
  const vm = process.env.LUVEX_NATIVE_LUAU;
  if (!vm) return;
  const dir = mkdtempSync(join(tmpdir(),"luvex-terminal-guard-"));
  try {
    const file = join(dir,"control.luau");
    const execute = (source: string) => {
      writeFileSync(file, `
local configure=assert(loadstring(${JSON.stringify(source)}))()
local setProvider, guard, shared, explicitNil=configure()
local effects={}
local errorToken={}
local provider=setmetatable({}, {__index=function(_,key)
    table.insert(effects,"lookup:" .. key)
    return function(value)
        table.insert(effects,"sink:" .. tostring(value))
        if value == "throw" then error(errorToken,0) end
        return "ignored",nil,5
    end
end})
assert(select("#",guard(1))==0)
assert(select("#",shared(2))==0)
assert(select("#",explicitNil(3))==1 and explicitNil(3)==nil)
setProvider(provider)
assert(select("#",guard(nil))==0)
assert(select("#",shared(17))==0)
local ok,reason=pcall(guard,"throw")
assert(not ok and reason==errorToken)
setProvider(nil)
assert(select("#",guard(9))==0)
print(table.concat(effects,","))
`);
      return execFileSync(vm,["-O"+profile[1],file],{encoding:"utf8",timeout:5000});
    };
    expect(execute(out.source)).toBe(execute(read("observations.luau").toString()));
  } finally {rmSync(dir,{recursive:true,force:true});}
});
