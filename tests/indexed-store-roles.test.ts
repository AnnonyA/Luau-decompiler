import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { decompile } from "../src/decompile.js";

const read = (name: string) => readFileSync(new URL(`./fixtures/indexed-store-roles/${name}`, import.meta.url));
it("pins the exact returned store owner and a different-result control", () => {
  for (const line of read("sha256.txt").toString().trim().split("\n")) {
    const [sha, file] = line.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O1g1","O1g2"])("recovers descriptive roles without changing validation in %s", profile => {
  for (const kind of ["positive","negative"]) {
    const out=decompile(read(`${kind}-${profile}.luauc`),{opcodeEncoding:"official"});
    if(!out.ok)throw Error("decompilation failed");
    expect(out.validation).toEqual([]);
    if(profile==="O1g1")expect(out.source.includes("result[key] = value")).toBe(kind==="positive");
    else expect(out.source).toContain("function revise(source, slot, payload)");
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)continue;
    const dir=mkdtempSync(join(tmpdir(),"luvex-indexed-store-roles-"));
    try {
      const file=join(dir,"test.luau");
      const run=(src:string)=>{
        writeFileSync(file,`
local trace, marker, incoming, key, payload = {}, {}, {}, {}, {}
local destination, fail
local env=setmetatable({require=function()
    return function(input)
        assert(rawequal(input,incoming))
        table.insert(trace,"copy")
        destination=setmetatable({}, {__newindex=function(t,k,v)
            assert(k==key and (v==payload or v==nil))
            table.insert(trace,v==payload and "payload" or "nil")
            if fail then error(marker,0) end
            rawset(t,k,v)
        end})
        return destination
    end
end},{__index=getfenv()})
local code=assert(loadstring(${JSON.stringify(src)}))
setfenv(code,env)
local revise=code()
for _,v in ipairs({payload,false}) do
    local packet=table.pack(revise(incoming,key,if v==false then nil else v))
    print(packet.n,rawequal(packet[1],destination),rawequal(packet[1],incoming))
end
fail=true
local ok,err=pcall(revise,incoming,key,payload)
assert(not ok and err==marker)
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
