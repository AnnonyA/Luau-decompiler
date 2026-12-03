import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/native-terminal-case-lanes/${file}`,import.meta.url));
it("pins one native phase join and truly separate authored calls",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("preserves lifecycle phase order and common native sites at %s",profile=>{
  const out=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!out.ok)throw new Error(out.error);
  expect(out.validation).toEqual([]);
  const [joined,distinct]=out.source.split("local function authored");
  expect(joined!.match(/:derive\(/g)).toHaveLength(2);
  expect(distinct!.match(/:derive\(/g)).toHaveLength(2);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-case-lanes-"));
  try{
    const file=join(dir,"native.luau");
    const execute=(src:string)=>{
      writeFileSync(file,`
local update,authored=assert(loadstring(${JSON.stringify(src)}))()
local trace,sites,token={},{},{}
local phases=setmetatable({}, {__index=function(_,k)
    table.insert(trace,"phase:"..k)
    return k
end})
local node={}
function node:derive(v)
    table.insert(sites,debug.info(2,"l"))
    table.insert(trace,"derive:"..v)
    return v*2,nil,19
end
function node:combine(v, partial, ...)
    assert(select("#",...)==0)
    table.insert(trace,"combine:"..partial)
    return v+partial
end
function node:apply(v)
    table.insert(trace,"apply:"..v)
end
function node:reject(v)
    table.insert(trace,"reject:"..v)
    error(token,0)
end
update(node,"Init",1,phases)
assert(node.value==3 and node.pending==nil)
for _,p in ipairs({"Mount","Update","Reconcile"}) do
    update(node,p,2,phases)
    assert(node.pending==6)
end
assert(#sites==4 and sites[1]~=sites[2] and sites[2]==sites[3] and sites[3]==sites[4])
update(node,"Idle",3,phases)
local ok,err=pcall(update,node,"Bad",4,phases)
assert(not ok and err==token)
authored(node,"Mount",5,phases)
authored(node,"Update",5,phases)
assert(node.pending==15 and #sites==6 and sites[5]~=sites[6])
print(table.concat(trace,","))
`);
      return execFileSync(vm,["-O"+profile[1],file],{encoding:"utf8",timeout:5000});
    };
    expect(execute(out.source)).toBe(execute(read("observations.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
