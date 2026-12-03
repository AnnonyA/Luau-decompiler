import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/native-inline-reject-join/${file}`,import.meta.url));
it("pins both shared reject and independent cleanup paths",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("preserves cleanup order and a five-value rejection in %s",profile=>{
  const out=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!out.ok)throw new Error(out.error);
  expect(out.validation).toEqual([]);
  const shared=out.source.split("local function shared")[1]?.split("local function separate")[0];
  const separate=out.source.split("local function separate")[1];
  expect(shared?.match(/\w+\(\.\.\.\)/g)).toHaveLength(1);
  expect(separate?.match(/\w+\(\.\.\.\)/g)).toHaveLength(2);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-inline-reject-join-"));
  try{
    const path=join(dir,"native.luau");
    const execute=(src:string)=>{
      writeFileSync(path,`
local build=assert(loadstring(${JSON.stringify(src)}))()
local sites, trace = {}, {}
local token={}
local function exercise(limit, want, index)
    local active
    local fail=false
    local list=setmetatable({}, {__len=function()
        table.insert(trace,"len")
        return 2
    end})
    for i=1,2 do list[i]={cancel=function()
        assert(not active())
        table.insert(trace,"cancel"..i)
        if fail then error(token,0) end
    end} end
    local shared,separate,read=build(list,limit,function(...)
        assert(active())
        local a=table.pack(...)
        assert(a.n==5 and a[1]==nil and a[2]==token and a[3]==nil and a[4]==13 and a[5]==nil)
        table.insert(sites,debug.info(2,"l"))
        table.insert(trace,"reject")
    end)
    active=read
    local f=index==1 and shared or separate
    local before=#sites
    if want then
        fail=true
        local ok,result=pcall(f,nil,token,nil,13,nil)
        assert(not ok and result==token and #sites==before and not active())
        fail=false
    end
    f(nil,token,nil,13,nil)
    assert(active()==want and #sites-before==(want and 1 or 0))
end
exercise(nil,true,1)
exercise(3,true,1)
exercise(1,false,1)
exercise(nil,true,2)
exercise(3,true,2)
assert(sites[1]==sites[2] and sites[3]~=sites[4])
print(table.concat(trace,","))
`);
      return execFileSync(vm,["-O"+profile[1],path],{encoding:"utf8",timeout:5000});
    };
    expect(execute(out.source)).toBe(execute(read("observations.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
