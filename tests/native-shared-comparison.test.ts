import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/native-shared-comparison/${file}`,import.meta.url));
it("pins shared and separate native comparisons",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("preserves comparison sites and guard effects in %s",profile=>{
  const out=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});if(!out.ok)throw new Error(out.error);
  expect(out.validation).toEqual([]);
  const [shared,distinct]=out.source.split("local function independent");
  expect(shared!.match(/\w+ == \w+/g)).toHaveLength(profile.startsWith("O0")?2:1);
  expect(distinct!.match(/\w+ == \w+/g)).toHaveLength(3);
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-shared-comparison-"));
  try{
    const path=join(dir,"native.luau");
    const execute=(src:string)=>{
      writeFileSync(path,`
local one,independent=assert(loadstring(${JSON.stringify(src)}))()
local trace,sites={},{}
local token={}
local eq={__eq=function(a,b)
    table.insert(trace,"eq")
    table.insert(sites,debug.info(2,"l"))
    return a.key==b.key
end}
local a,b=setmetatable({key=7},eq),setmetatable({key=7},eq)
local phase
local function case(name,x)
    table.insert(trace,name)
    return phase==x
end
local g={
    other=function() return case("other",1) end,
    frozen=function() return case("freeze",2) end,
    meta=function()
        if phase==6 then error(token,0) end
        if case("meta",3) then return false end
    end,
    skip=function() return case("skip",4) end,
    sameType=function() table.insert(trace,"same"); return phase~=5 end
}
for i=1,5 do
    phase=i
    local before=#sites
    assert(one(a,b,g)==(i~=5))
    assert(#sites-before==(i==5 and 0 or 1))
end
assert(sites[1]==sites[2] and sites[2]==sites[3])
for i=1,3 do phase=i; assert(independent(a,b,g)) end
assert(sites[5]~=sites[6] and sites[6]~=sites[7] and sites[5]~=sites[7])
phase=6
local ok,err=pcall(one,a,b,g)
assert(not ok and err==token and #sites==7)
print(table.concat(trace,","))
`);
      return execFileSync(vm,["-O"+profile[1],path],{encoding:"utf8",timeout:5000});
    };
    expect(execute(out.source)).toBe(execute(read("observations.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
