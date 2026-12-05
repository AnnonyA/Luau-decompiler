import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.js";

const file=(name:string)=>readFileSync(new URL(`./fixtures/native-inline-repeat-scan/${name}`, import.meta.url));
it("seals numeric repeat scans and their mutated control",()=>{
  for(const line of file("sha256.txt").toString().trim().split("\n")){
    const [sha,path]=line.split("  ");
    expect(createHash("sha256").update(file(path!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g2","O1g2","O2g2"])("preserves scoped repeat tests, misses, and runtime proxy effects in %s",profile=>{
  for (const kind of ["scan","mutated"]){
    const bytes=file(`${kind}-${profile}.luauc`);
    const result=decompile(bytes,{opcodeEncoding:"official"});
    if(!result.ok)throw Error(result.error);
    expect(result.validation).toEqual([]);
    if(profile==="O2g2"){
      const old=decompile(bytes,{opcodeEncoding:"official",recoverInlinedFunctions:false});
      if(!old.ok)throw Error(old.error);
      const pattern=/scan\(\s*\{/g;
      if(kind==="scan"){
        expect(result.source.match(pattern)).toHaveLength(2);
        expect(old.source.match(pattern)).toBeNull();
      } else expect(result.source.match(pattern)).toEqual(old.source.match(pattern));
    }
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)continue;
    const dir=mkdtempSync(join(tmpdir(),"luvex-repeat-type-guard-"));
    try{
      const path=join(dir,"trace.luau");
      const run=(src:string)=>{
        writeFileSync(path,`
local values=table.pack(assert(loadstring(${JSON.stringify(src)}))())
assert(values.n==4 and values[4]==nil)
print(values[1], values[2])
local scan=values[3]
local log, marker={}, {}
local fail
local proxy=setmetatable({}, {__index=function(_,key)
    log[#log+1]=key
    if fail then error(marker,0) end
    if key==1 then return 3 end
    if key==2 then return -1 end
    error("bad index")
end})
assert(scan(proxy)==2)
fail=true
local ok,why=pcall(scan,proxy)
assert(not ok and why==marker)
print(table.concat(log,","))
`);
        return execFileSync(vm,["-"+profile.slice(0,2),path],{encoding:"utf8",timeout:5000});
      };
      expect(run(result.source)).toEqual(run(file(`${kind}.luau`).toString()));
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});
