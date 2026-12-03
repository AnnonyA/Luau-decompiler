import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/native-returning-nil-phi/${file}`,import.meta.url));
it("pins a same-split nil and an independently retained runtime value",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("preserves nil and non-nil incoming arms in %s",profile=>{
  const result=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!result.ok)throw new Error(result.error);
  expect(result.validation).toEqual([]);
  const [shared,guarded]=result.source.split("local function guarded");
  const fixed=/return \w+\(\w+, \w+\), nil/g;
  expect(shared!.match(fixed)).toHaveLength(1);
  expect(guarded!.match(fixed)).toHaveLength(2);
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-returning-nil-phi-"));
  try{
    const path=join(dir,"native.luau");
    const execute=(src:string)=>{
      writeFileSync(path,`
local shared,guarded=assert(loadstring(${JSON.stringify(src)}))()
local token,state,values,trace,sites={},{},{},{},{}
local throwing=false
local function report(message)
    assert(message=="invalid")
    table.insert(trace,"report")
    if throwing then error(token,0) end
end
local function done(value,st)
    assert(st==state)
    table.insert(sites,debug.info(2,"l"))
    table.insert(trace,if value==token then "token" elseif value==values then "table" else tostring(value))
    return value,8,nil
end
local function expectResult(n,value,...)
    local result=table.pack(...)
    assert(result.n==n and result[1]==value and (n~=3 or result[2]=="abort"))
end
local function read(x) assert(x==state); table.insert(trace,"read"); return token,nil,7,nil end
expectResult(2,token,shared(read,state,token,report,done))
expectResult(2,values,shared(values,state,token,report,done))
expectResult(2,nil,shared(false,state,token,report,done))
assert(sites[1]==sites[2] and sites[2]==sites[3])
expectResult(3,nil,shared(function() return nil,token end,state,token,report,done))
expectResult(2,token,guarded(false,state,token,report,done))
expectResult(2,false,guarded(false,state,false,report,done))
assert(#sites==5)
throwing=true
local ok,failure=pcall(shared,false,state,token,report,done)
assert(not ok and failure==token and #sites==5)
print(table.concat(trace,","))
`);
      return execFileSync(vm,["-O"+profile[1],path],{encoding:"utf8",timeout:5000});
    };
    expect(execute(result.source)).toBe(execute(read("observations.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
