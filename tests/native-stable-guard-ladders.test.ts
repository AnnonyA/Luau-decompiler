import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/native-stable-guard-ladders/${file}`,import.meta.url));
it("pins the stable and modified flag witnesses",()=>{
  for(const line of read("sha256.txt").toString().trim().split("\n")){
    const [sha,file]=line.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("preserves four middleware modes and genuine flag writes at %s",profile=>{
  const out=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!out.ok)throw new Error(out.error);
  expect(out.validation).toEqual([]);
  expect(out.source.split("local function mutable")[0]!.match(/function \w+\.Invoke\(/g)).toHaveLength(3);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-stable-guard-"));
  try{
    const file=join(dir,"native.luau");
    const execute=(source:string)=>{
      writeFileSync(file,`
local attach,mutable=assert(loadstring(${JSON.stringify(source)}))()
local trace={}
local token={}
local function make(kind)
    assert(kind=="Remote")
    table.insert(trace,"make")
    return {}
end
local function label(name)
    return setmetatable({function(...)
        table.insert(trace,name .. ":" .. select("#",...))
        return ...
    end}, {__len=function()
        table.insert(trace,"len:" .. name)
        return 1
    end})
end
local function dispatch(...)
    table.insert(trace,"dispatch:" .. select("#",...))
    if select(1,...)=="throws" then error(token,0) end
    return ...
end
local inc,out=label("in"),label("out")
for _,pair in ipairs({{false,false},{inc,false},{false,out},{inc,out}}) do
    local host=attach(make,token,pair[1],pair[2],dispatch)
    assert(host.slot=="active" and host.Parent==token)
    local pack=table.pack(host.Invoke("ok",nil,17,nil))
    assert(pack.n==4 and pack[1]=="ok" and pack[2]==nil and pack[3]==17 and pack[4]==nil)
    local ok,err=pcall(host.Invoke,"throws")
    assert(not ok and err==token)
end
local yes,no=function()return true end,function()return false end
local changed=mutable(yes,no,function(a) assert(a); return false end,dispatch)
assert(changed.Invoke("original")=="original")
local retained=mutable(yes,no,function(a)return a end,dispatch)
assert(retained.Invoke("rest")=="retained")
local other=mutable(no,yes,function()error("not reached")end,dispatch)
assert(other.Invoke("rest")=="other")
print(table.concat(trace,","))
`);
      return execFileSync(vm,["-O"+profile[1],file],{encoding:"utf8",timeout:5000});
    };
    expect(execute(out.source)).toBe(execute(read("observations.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
