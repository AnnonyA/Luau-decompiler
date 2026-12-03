import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/native-shared-update-lane/${file}`,import.meta.url));
it("pins one native update lane and two separate authored lanes",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("keeps derivation distinct from the pending-only route in %s",profile=>{
  const out=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});if(!out.ok)throw new Error(out.error);
  expect(out.validation).toEqual([]);
  const [shared,distinct]=out.source.split("local function separate");
  expect(shared!.match(/:derive\(/g)).toHaveLength(1);
  expect(distinct!.match(/:derive\(/g)).toHaveLength(2);
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-shared-update-lane-"));
  try{
    const path=join(dir,"native.luau");
    const execute=(src:string)=>{
      writeFileSync(path,`
local shared,separate=assert(loadstring(${JSON.stringify(src)}))()
local trace,sites={},{}
local stable,changed,original,pending,rewrite={},{},{amount=1},{amount=8},{derived=true}
local failure={}
local fail=false
local self=setmetatable({}, {__index=function(_,key)
    table.insert(trace,"get:"..key)
    if key=="props" then return stable end
    if key=="state" then return original end
    return function(_,props,state)
        table.insert(sites,debug.info(2,"l"))
        table.insert(trace,if props==changed then "changed" else "stable")
        if fail then error(failure,0) end
        if state.amount==8 then return rewrite end
    end
end})
local function merge(...)
    local list=table.pack(...)
    table.insert(trace,"merge:"..list.n)
    local result={}
    for i=1,list.n do
        if list[i]~=nil then
            for key,value in pairs(list[i]) do result[key]=value end
        end
    end
    return result
end
local r=table.pack(shared(self,stable,{amount=4},nil,merge))
assert(r.n==2 and r[1].amount==4 and r[2]==nil)
r=table.pack(shared(self,changed,nil,pending,merge))
assert(r.n==2 and r[1].amount==8 and r[1].derived and r[2]==nil)
r=table.pack(shared(self,stable,nil,pending,merge))
assert(r.n==2 and r[1]==pending and r[2]==nil and #sites==2 and sites[1]==sites[2])
separate(self,stable,false,nil,merge)
separate(self,changed,nil,nil,merge)
assert(#sites==4 and sites[3]~=sites[4])
fail=true
local ok,err=pcall(shared,self,changed,nil,nil,merge)
assert(not ok and err==failure and #sites==5)
print(table.concat(trace,","))
`);
      return execFileSync(vm,["-O"+profile[1],path],{encoding:"utf8",timeout:5000});
    };
    expect(execute(out.source)).toBe(execute(read("observations.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
