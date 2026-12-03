import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/native-ordered-guard-joins/${file}`,import.meta.url));
it("pins one native three-way join and independent authored pauses",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("preserves the operand order and single native pause at %s",profile=>{
  const out=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!out.ok)throw new Error(out.error);
  expect(out.validation).toEqual([]);
  const [shared,distinct]=out.source.split("local function authored");
  expect(shared!.match(/:pause\(\)/g)).toHaveLength(1);
  expect(distinct!.match(/:pause\(\)/g)).toHaveLength(2);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-ordered-join-"));
  try{
    const file=join(dir,"native.luau");
    const execute=(src:string)=>{
      writeFileSync(file,`
local tick,authored=assert(loadstring(${JSON.stringify(src)}))()
local trace,sites={},{}
local watch={pause=function() table.insert(sites,debug.info(2,"l")); table.insert(trace,"pause") end}
local mt={__le=function(a,b)
    table.insert(trace,"le:"..a.name..":"..b.name)
    return a.value<=b.value
end}
local function state(from,to,elapsed,duration)
    local fields={from=from,to=to,
        elapsed=setmetatable({name="elapsed",value=elapsed},mt),
        duration=setmetatable({name="duration",value=duration},mt),watch=watch}
    return setmetatable({},{
        __index=function(_,key) table.insert(trace,"read:"..key);return fields[key] end,
        __newindex=function(_,key,value) table.insert(trace,"write:"..key);fields[key]=value end
    })
end
assert(tick(state(1,1,0,1))==1)
assert(tick(state(1,2,2,1))==2)
assert(tick(state(1,"two",0,1))=="two")
assert(tick(state(1,2,0,1))==1)
assert(tick(state(1,2,0/0,1))==1)
assert(#sites==3 and sites[1]==sites[2] and sites[2]==sites[3])
assert(authored(state(1,2,0,1),true,true)==2)
assert(authored(state(1,2,0,1),false,false)==2)
assert(#sites==5 and sites[4]~=sites[5])
print(table.concat(trace,","))
`);
      return execFileSync(vm,["-O"+profile[1],file],{encoding:"utf8",timeout:5000});
    };
    expect(execute(out.source)).toBe(execute(read("observations.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
