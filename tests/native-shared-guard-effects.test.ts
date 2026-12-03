import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/native-shared-guard-effects/${file}`,import.meta.url));
it("pins one shared guarded effect and two independently authored lanes",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("keeps shared and separate timer calls observable at %s",profile=>{
  const out=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!out.ok)throw new Error(out.error);
  expect(out.validation).toEqual([]);
  const [common,separate]=out.source.split("local function authored");
  expect(common!.match(/:start\(\)/g)).toHaveLength(1);
  expect(separate!.match(/:start\(\)/g)).toHaveLength(2);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-guard-effects-"));
  try{
    const file=join(dir,"control.luau");
    const run=(source:string)=>{
      writeFileSync(file,`
local update,authored=assert(loadstring(${JSON.stringify(source)}))()
local sites,zeroes,trace={},{},{}
local token={}
local watch={
    zero=function() table.insert(zeroes,debug.info(2,"l")); table.insert(trace,"zero") end,
    start=function() table.insert(sites,debug.info(2,"l")); table.insert(trace,"start") end,
}
local fields={watch=watch,kind="number",goal=0,speed=10,damping=1,position={0},velocity={0}}
local state=setmetatable({},{
    __index=function(_,k) table.insert(trace,"read:"..k); return fields[k] end,
    __newindex=function(_,k,v) table.insert(trace,"write:"..k); fields[k]=v end
})
local function convert(goal)
    table.insert(trace,"convert:"..tostring(goal))
    if goal=="throw" then error(token,0) end
    return if type(goal)=="number" then {goal} else {}
end
assert(update(state,10,10,1,convert))
assert(not update(state,10,10,2,convert))
assert(update(state,"jump",10,2,convert))
assert(not update(state,"jump",10,2,convert))
local ok,err=pcall(update,state,"throw",10,2,convert)
assert(not ok and err==token and fields.goal=="jump")
assert(#sites==3 and #zeroes==3 and sites[1]==sites[2] and sites[2]==sites[3])
assert(zeroes[1]==zeroes[2] and zeroes[2]==zeroes[3])
assert(authored(state,true,true)=="position")
assert(authored(state,false,false)=="velocity")
assert(sites[4]~=sites[5] and zeroes[4]~=zeroes[5])
print(table.concat(trace,","))
`);
      return execFileSync(vm,["-O"+profile[1],file],{encoding:"utf8",timeout:5000});
    };
    expect(run(out.source)).toBe(run(read("controls.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
