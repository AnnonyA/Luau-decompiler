import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/native-terminal-either-returns/${file}`,import.meta.url));
it("pins one shared empty route and two independent terminal calls",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("preserves terminal arity and actual call sites in %s",profile=>{
  const out=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!out.ok)throw new Error(out.error);
  expect(out.validation).toEqual([]);
  const [shared,separate]=out.source.split("local function separate");
  expect(shared!.match(/return \w+\(\{\}\)/g)).toHaveLength(1);
  expect(separate!.match(/return \w+\(\{\}\)/g)).toHaveLength(2);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-either-return-"));
  try{
    const file=join(dir,"native.luau");
    const execute=(src:string)=>{
      writeFileSync(file,`
local shared,separate=assert(loadstring(${JSON.stringify(src)}))()
local calls,sites,objects,token={},{},{},{}
local function list(name,size)
    return setmetatable({}, {__len=function()
        table.insert(calls,name)
        if size<0 then error(token,0) end
        return size
    end})
end
local function fallback(value)
    table.insert(sites,debug.info(2,"l"))
    table.insert(objects,value)
    assert(type(value)=="table" and not next(value))
    return nil,"empty",nil,17,nil
end
local function process(_, amount)
    return nil,amount,nil,23,nil
end
local zero,one,broken=list("zero",0),list("one",1),list("broken",-1)
local a=table.pack(shared(zero,1,fallback,process))
local b=table.pack(shared(one,0,fallback,process))
local c=table.pack(shared(one,2,fallback,process))
assert(a.n==5 and a[2]=="empty" and a[4]==17 and b.n==5 and b[2]=="empty" and b[4]==17)
assert(c.n==5 and c[2]==2 and c[4]==23 and objects[1]~=objects[2])
local ok,err=pcall(shared,broken,0,fallback,process)
assert(not ok and err==token and #sites==2 and sites[1]==sites[2])
separate(zero,1,fallback,process)
separate(one,0,fallback,process)
assert(#sites==4 and sites[3]~=sites[4])
print(table.concat(calls,","))
`);
      return execFileSync(vm,["-O"+profile[1],file],{encoding:"utf8",timeout:5000});
    };
    expect(execute(out.source)).toBe(execute(read("observations.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
