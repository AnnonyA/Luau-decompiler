import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { decompile } from "../src/decompile.js";

const read = (name: string) => readFileSync(new URL(`./fixtures/native-field-functions/${name}`, import.meta.url));
it("pins the native field name and distinct spelled helper contrast", () => {
  for (const line of read("sha256.txt").toString().trim().split("\n")) {
    const [sha, file] = line.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g2","O1g2","O2g2"])("keeps the native debug name and captured cell in %s", profile => {
  for (const kind of ["def","local"]) {
    const out=decompile(read(`${kind}-${profile}.luauc`),{opcodeEncoding:"official"});
    if(!out.ok)throw Error("decompilation failed");
    expect(out.validation).toEqual([]);
    if(kind==="def")expect(out.source).toMatch(/function \w+\.warn\(/);
    else expect(out.source).toMatch(/local function warn2\(/);
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)continue;
    const dir=mkdtempSync(join(tmpdir(),"luvex-native-field-functions-"));
    try {
      const file=join(dir,"test.luau");
      const run=(src:string)=>{
        writeFileSync(file,`
local trace, thrown={},{}
local env=setmetatable({
    observe=function() end,
    warn=function(value)
        table.insert(trace,value)
        if value=="throw" then error(thrown,0) end
    end,
},{__index=getfenv()})
local code=assert(loadstring(${JSON.stringify(src)}))
setfenv(code,env)
local first,second=code().warn,code().warn
assert(not rawequal(first,second))
print(debug.info(first,"n"),debug.info(second,"n"))
local r=table.pack(first("one"))
assert(r.n==2 and r[1]==1 and r[2]==nil)
local ok,err=pcall(first,"throw")
assert(not ok and err==thrown)
assert(first("three")==3 and second("independent")==1)
print(table.concat(trace,","))
`);
        return execFileSync(vm,["-"+profile.slice(0,2),file],{encoding:"utf8",timeout:5000});
      };
      expect(run(out.source)).toEqual(run(read(kind+".luau").toString()));
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});
