import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.js";
import { nativePrimitiveSearchLines } from "../src/reconstruct/PrimitiveRegions.js";

const file = (name: string) => readFileSync(new URL(`./fixtures/native-inline-array-search/${name}`, import.meta.url));
it("pins the search profiles and the original source", () => {
  for (const line of file("sha256.txt").toString().trim().split("\n")) {
    const [hash,path] = line.split("  ");
    expect(createHash("sha256").update(file(path!)).digest("hex")).toBe(hash);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])(
  "reuses a primitive search only for fresh lists in %s", profile => {
    const bytes=file(`search-${profile}.luauc`);
    const result=decompile(bytes,{opcodeEncoding:"official"});
    if (!result.ok) throw Error(result.error);
    expect(result.validation).toEqual([]);
    if (profile.startsWith("O2")) {
      expect(nativePrimitiveSearchLines(result.module).size).toBeGreaterThan(0);
      expect(result.source.match(/findKey\(\s*\{/g)).toHaveLength(2);
      const old=decompile(bytes,{opcodeEncoding:"official",recoverInlinedFunctions:false});
      if(!old.ok)throw Error(old.error);
      expect(old.source.match(/findKey\(\s*\{/g)).toBeNull();
    }
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)return;
    const dir=mkdtempSync(join(tmpdir(),"luvex-native-array-search-"));
    try {
      const path=join(dir,"run.luau");
      function run(source:string) {
        writeFileSync(path,`
local values=table.pack(assert(loadstring(${JSON.stringify(source)}))())
assert(values.n==4 and values[4]==nil)
print(values[1],values[2])
local via=values[3]
local log, marker={}, {}
local fail
local proxy=setmetatable({}, {__iter=function()
    log[#log+1]="iter"
    local step=0
    return function(_, previous)
        step+=1
        log[#log+1]="next:" .. tostring(previous)
        if fail then error(marker,0) end
        if step==1 then return "foreign key","target" end
        return nil
    end, {}, nil
end})
print(via(proxy,"target"), via(proxy,"miss"))
fail=true
local ok,err=pcall(via,proxy,"target")
assert(not ok and err==marker)
print(table.concat(log,";"))
`);
        return execFileSync(vm,["-"+profile.slice(0,2),path],{encoding:"utf8",timeout:5000});
      }
      expect(run(result.source)).toBe(run(file("search.luau").toString()));
    } finally {rmSync(dir,{recursive:true,force:true});}
  }
);
