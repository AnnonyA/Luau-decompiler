import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/native-shared-call-tails/${file}`,import.meta.url));
it("pins shared-callee and independently authored terminal paths",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("rejoins only the one native closure and call lane at %s", profile=>{
  const vm=process.env.LUVEX_NATIVE_LUAU;
  for(const kind of ["shared","separate"]){
    const out=decompile(read(`${kind}-${profile}.luauc`),{opcodeEncoding:"official"});
    if(!out.ok)throw new Error(out.error);
    expect(out.validation).toEqual([]);
    const effects=out.source.match(/:dispose\(/g)?.length??0;
    if(kind==="shared")expect(effects).toBe(1);
    else expect(effects).toBeGreaterThanOrEqual(2);
    if(!vm)continue;
    const dir=mkdtempSync(join(tmpdir(),"luvex-native-shared-call-tail-"));
    try{
      const file=join(dir,"native.luau");
      const execute=(source:string)=>{
        writeFileSync(file,`
local prepare=assert(loadstring(${JSON.stringify(source)}))()
local sites,reads = {},{}
local nilMarker,thrown = {},{}
local disposed=0
local observe=prepare(function(key)
    assert(key=="object")
    table.insert(sites,debug.info(2,"l"))
    return setmetatable({dispose=function()
        disposed+=1
    end}, {__index=function(_,name)
        table.insert(reads,name)
        if name=="throws" then error(thrown,0) end
        if name=="nilValue" then return nil end
        return false
    end})
end,nilMarker)
local first=table.pack(observe("object","nilValue"))
local nextValue=table.pack(observe("object","falseValue"))
assert(first.n==2 and first[1] and first[2]==nil)
assert(nextValue.n==2 and nextValue[1] and nextValue[2]==false)
assert(select("#",observe("object","nilValue"))==2)
assert(select("#",observe("object","falseValue"))==2)
local ok,reason=observe("object","throws")
assert(not ok and reason==thrown and disposed==3 and #sites==3)
print(sites[1]==sites[2],sites[2]==sites[3],table.concat(reads,","),disposed)
`);
        return execFileSync(vm,["-O"+profile[1],file],{encoding:"utf8",timeout:5000});
      };
      const observed=execute(read(kind+".luau").toString());
      expect(observed.startsWith(kind==="shared"?"true\ttrue\t":"false\ttrue\t")).toBe(true);
      expect(execute(out.source)).toBe(observed);
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});
