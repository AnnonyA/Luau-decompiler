import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/native-projected-guard/${file}`,import.meta.url));
it("pins a projected early return and three independent notification sites",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("preserves returning and throwing diagnostic calls in %s",profile=>{
  const result=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!result.ok)throw new Error(result.error);
  expect(result.validation).toEqual([]);
  const [shared,distinct]=result.source.split("local function separate");
  expect(shared).toMatch(/if .*\.before or .*\.inflight or .*\.render then/);
  expect(distinct!.match(/"diagnostic"/g)).toHaveLength(3);
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-projected-guard-"));
  try{
    const path=join(dir,"native.luau");
    const execute=(src:string)=>{
      writeFileSync(path,`
local update,separate=assert(loadstring(${JSON.stringify(src)}))()
local token={}
local calls,sites,notifySites={},{},{}
local phase
local throwing=false
local function add(label) table.insert(calls,phase..":"..label) end
local function bad() error(token,0) end
local values={before="before",inflight="inflight",render="render",closed="closed",init="init",mounted="mounted",updated="updated",reconcile="reconcile",idle="idle",
    messages={before="before:%s",inflight="inflight:%s",render="render:%s",default="other:%s"},id="probe",props={}}
values.notify=function(message)
    add("notify:"..message)
    if message=="diagnostic" then table.insert(notifySites,debug.info(2,"l")) end
    if throwing then bad() end
end
values.merge=function(base,part)
    add("merge")
    table.insert(sites,debug.info(2,"l"))
    return {x=base.x+(part and part.amount or 0)}
end
values.derive=function() add("derive"); return {amount=0} end
values.apply=function(_,v) assert(v.x==3); add("apply") end
values.after=function() return nil,3,nil end
local environment=setmetatable({}, {__index=function(_,k)
    if k=="phase" then return phase end
    return values[k]
end})
values.state={x=1}
phase="before"
update(environment,phase,{amount=2})
phase="idle"
update(environment,phase,{amount=2})
assert(#sites==2 and sites[1]==sites[2])
phase="closed"
update(environment,phase,{amount=2})
assert(#sites==2)
phase="render"
throwing=true
local ok,failure=pcall(update,environment,phase,{amount=2})
assert(not ok and failure==token and #sites==2)
throwing=false
phase="idle"
update(environment,phase,function(state,props)
    assert(state.x==1 and props==values.props)
    add("updater")
    return nil
end)
assert(#sites==2)
for _,key in ipairs({"before","inflight","render"}) do
    phase=key
    local a=table.pack(separate(environment,key)); assert(a.n==3 and a[2]==3)
end
assert(#notifySites==3 and notifySites[1]~=notifySites[2] and notifySites[2]~=notifySites[3])
print(table.concat(calls,","))
`);
      return execFileSync(vm,["-O"+profile[1],path],{encoding:"utf8",timeout:5000});
    };
    expect(execute(result.source)).toBe(execute(read("observations.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
