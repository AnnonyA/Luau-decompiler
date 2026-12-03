import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(name:string)=>readFileSync(new URL(`./fixtures/native-either-call-lane/${name}`,import.meta.url));
it("pins the original single-site and separate-site bytecodes",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,path]=row.split("  ");
    expect(createHash("sha256").update(read(path!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("preserves allocation identity and event/default route order at %s",profile=>{
  const out=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!out.ok)throw new Error(out.error);
  expect(out.validation).toEqual([]);
  const [shared, distinct]=out.source.split("local function makeDistinctSetter");
  expect(shared!.match(/\.manager\s*=(?!=)/g)).toHaveLength(1);
  expect(distinct!.match(/\.manager\s*=(?!=)/g)).toHaveLength(2);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-either-call-"));
  try{
    const file=join(dir,"control.luau");
    const run=(src:string)=>{
      writeFileSync(file,`
local makeShared,makeDistinct=assert(loadstring(${JSON.stringify(src)}))()
local Event,Change,Binding={},{},{}
local sentinelA,sentinelB,marker={},{},{}
local sites,observations={},{}
local function note(value) table.insert(observations,value) end
local tags={Event=Event,Change=Change,Binding=Binding}
local api=setmetatable({
    of=function(obj) return if type(obj)=="table" then obj.kind else nil end,
    bind=function(node,key,value) note("bind:"..key); node.target[key]=value end,
},{__index=function(_,key) note("read:"..key); return tags[key] end})
local function create(obj)
    table.insert(sites,debug.info(2,"l"))
    note("create:"..obj.name)
    if obj.name=="throws" then error(marker,0) end
    return {
        event=function(_,label,v) note("event:"..label..":"..v) end,
        change=function(_,label,v) note("change:"..label..":"..v) end,
    }
end
local function node(name)
    return {target={name=name},disconnects={}}
end
local event,change={kind=Event,name="e"},{kind=Change,name="c"}
local a,b=node("one"),node("two")
local set=makeShared(api,create,sentinelA,sentinelB)
set(a,event,"X")
set(b,change,"Y")
set(b,change,"Z")
set(a,sentinelA,"ignored")
assert(sites[1]==sites[2] and #sites==2)
local close=function()note("disconnect")end
a.disconnects.color=close
local v={kind=Binding}
set(a,"color",v,{kind=Binding})
assert(a.disconnects.color==nil and a.target.color==v)
set(a,"primitive",7)
assert(a.target.primitive==7)
local ok,err=pcall(set,node("throws"),event,"never")
assert(not ok and err==marker)
assert(sites[1]==sites[3])
local external=makeDistinct(api,create)
external(node("three"),event,"A")
external(node("four"),change,"B")
assert(#sites==5 and sites[4]~=sites[5])
print(table.concat(observations,","))
`);
      return execFileSync(vm,["-O"+profile[1],file],{encoding:"utf8",timeout:5000});
    };
    expect(run(out.source)).toBe(run(read("observed.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
