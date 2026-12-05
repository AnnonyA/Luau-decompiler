import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.js";

const file=(name:string)=>readFileSync(new URL(`./fixtures/native-inline-record-rows/${name}`,import.meta.url));
it("pins the private rows and both mutation controls",()=>{
  for (const line of file("sha256.txt").toString().trim().split("\n")) {
    const [hash,path]=line.split("  ");
    expect(createHash("sha256").update(file(path!)).digest("hex")).toBe(hash);
  }
});
it.each(["O0g2","O1g2","O2g2"])("recovers only bounds-proved reads of private rows in %s",profile=>{
  for (const kind of ["private","escaped","written"]){
    const bytes=file(`${kind}-${profile}.luauc`);
    const result=decompile(bytes,{opcodeEncoding:"official"});
    if(!result.ok)throw Error(result.error);
    expect(result.validation).toEqual([]);
    if(profile==="O2g2"){
      const old=decompile(bytes,{opcodeEncoding:"official",recoverInlinedFunctions:false});
      if(!old.ok)throw Error(old.error);
      const use=/nextShown\(\w+, [013]\)/g;
      if(kind==="private"){
        expect(result.source.match(use)).toHaveLength(3);
        expect(old.source.match(use)).toBeNull();
      }else expect(result.source.match(use)).toEqual(old.source.match(use));
    }
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)continue;
    const dir=mkdtempSync(join(tmpdir(),"luvex-row-projection-"));
    try {
      const path=join(dir,"replay.luau");
      function run(src:string){
        writeFileSync(path,`
local calls, marker = {}, {}
local f=assert(loadstring(${JSON.stringify(src)}))
local out
if ${kind==="escaped"} then
    local inspect=f()
    local fail
    local function exposure(rows)
        calls[#calls+1]="expose"
        rows[1]=setmetatable({}, {__index=function(_,key)
            calls[#calls+1]=key
            if fail then error(marker,0) end
            if key=="show" then return true end
            if key=="label" then return "dynamic" end
        end})
    end
    out=table.pack(inspect(exposure))
    fail=true
    local ok, err=pcall(inspect,exposure)
    assert(not ok and err==marker)
else out=table.pack(f()) end
assert(out.n==4 and out[4]==nil)
print(out[1],out[2],out[3])
print(table.concat(calls,","))
`);
        return execFileSync(vm,["-"+profile.slice(0,2),path],{encoding:"utf8",timeout:5000});
      }
      expect(run(result.source)).toEqual(run(file(`${kind}.luau`).toString()));
    } finally {rmSync(dir,{recursive:true,force:true});}
  }
});
