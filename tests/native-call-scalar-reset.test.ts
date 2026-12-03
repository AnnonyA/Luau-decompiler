import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/native-call-scalar-reset/${file}`,import.meta.url));
it("pins native shared and independent scalar reset sites",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("preserves the two NaN routes and distinct authored negative: %s",profile=>{
  const out=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!out.ok)throw new Error(out.error);
  expect(out.validation).toEqual([]);
  const [shared,separate]=out.source.split("local function separate");
  expect(shared!.match(/\.warn\)?\(/g)).toHaveLength(1);
  expect(separate!.match(/\.warn\)?\(/g)).toHaveLength(2);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-call-scalar-reset-"));
  try{
    const path=join(dir,"native.luau");
    const execute=(src:string)=>{
      writeFileSync(path,`
local shared,separate=assert(loadstring(${JSON.stringify(src)}))()
local sites,logs={},{}
local fail=false
local token={}
local observer=setmetatable({}, {__index=function(_,key)
    if key=="measure" then return function(x) return x end end
    assert(key=="warn")
    return function(label)
        if fail then error(token,0) end
        table.insert(logs,label)
        table.insert(sites,debug.info(2,"l"))
    end
end})
local nan=0/0
local function both(thread,left,right)
    local a,b=thread(left,right,observer)
    assert(a==0 and b==0)
end
both(shared,nan,4)
both(shared,4,nan)
both(shared,nan,nan)
assert(#sites==3 and sites[1]==sites[2] and sites[2]==sites[3])
both(separate,nan,4)
both(separate,4,nan)
assert(#sites==5 and sites[4]~=sites[5])
local a,b=shared(-0.0,math.huge,observer)
assert(1/a==-math.huge and b==math.huge and #sites==5)
fail=true
local ok,err=pcall(shared,4,nan,observer)
assert(not ok and err==token and #sites==5)
print(table.concat(logs,","))
`);
      return execFileSync(vm,["-O"+profile[1],path],{encoding:"utf8",timeout:5000});
    };
    expect(execute(out.source)).toBe(execute(read("observations.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
