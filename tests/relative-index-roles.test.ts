import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { decompile } from "../src/decompile.js";

const read = (name: string) => readFileSync(new URL(`./fixtures/relative-index-roles/${name}`, import.meta.url));
it("pins positive and non-indexing controls with and without debug names", () => {
  for (const line of read("sha256.txt").toString().trim().split("\n")) {
    const [sha, file] = line.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O1g1","O1g2"])("requires downstream indexed use and preserves names at %s",profile => {
  for (const kind of ["relative","no-index"]) {
    const out = decompile(read(`${kind}-${profile}.luauc`),{opcodeEncoding:"official"});
    if (!out.ok) throw Error("decompilation failed");
    expect(out.validation).toEqual([]);
    if (profile==="O1g2") expect(out.source).toContain("function pick(values, spot)");
    else expect(out.source.includes("function pick(array, index)")).toBe(kind==="relative");
    const vm = process.env.LUVEX_NATIVE_LUAU;
    if (!vm) continue;
    const dir=mkdtempSync(join(tmpdir(),"luvex-relative-index-"));
    try {
      const file=join(dir,"test.luau");
      const run=(src:string)=>{
        writeFileSync(file,`
local f=assert(loadstring(${JSON.stringify(src)}))()
local trace, thrown={},{}
local fail
local proxy=setmetatable({}, {
    __len=function() table.insert(trace,"len"); if fail then error(thrown,0) end; return 4 end,
    __index=function(_,k) table.insert(trace,"index:"..k); return 10*k end,
})
local r=table.pack(f(proxy,-2))
assert(r.n==1)
print("negative",r[1])
print("positive",f(proxy,1))
fail=true
local ok,err=pcall(f,proxy,0)
assert(not ok and err==thrown)
print(table.concat(trace,","))
`);
        return execFileSync(vm,["-O1",file],{encoding:"utf8",timeout:5000});
      };
      expect(run(out.source)).toEqual(run(read(kind+".luau").toString()));
    } finally {
      rmSync(dir,{recursive:true,force:true});
    }
  }
});
