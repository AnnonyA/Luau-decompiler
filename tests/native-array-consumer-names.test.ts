import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-array-consumer-names/"+name,import.meta.url));
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("uses only the array's proven positional consumer (%s)",profile=>{
  const filename=profile+".luauc",bytes=read(filename);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    read("sha256.txt").toString().split("\n").find(row=>row.endsWith("  "+filename))?.split("  ")[0]);
  const result=decompile(bytes,{opcodeEncoding:"official"});
  if(!result.ok)throw Error(result.error);
  expect(result.validation).toEqual([]);
  expect(result.source).toMatch(/function dense\(\)\s+local array =/);
  expect(result.source).not.toMatch(/function (?:unknown|dictionary)\(\)\s+local array =/);
  if(profile.endsWith("g2"))expect(result.source).toMatch(/function named\(\)\s+local deliberate =/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-array-consumers-"));
  try{
    const run=(source:string)=>{
      const target=join(dir,"trace.luau");
      writeFileSync(target,`
local order, seen = {}, {}
local scripts={Parent={at={},reader={}}}
local function visit(prefix, list, index)
    table.insert(order,prefix..":"..tostring(index))
    if index==-1 then assert(seen[list]) else seen[list]=true end
    local slot=if index<0 then #list+index+1 else index
    return rawget(list,slot)
end
local env=setmetatable({script=scripts,require=function(module)
    assert(module==scripts.Parent.at or module==scripts.Parent.reader)
    local prefix=if module==scripts.Parent.at then "at" else "reader"
    return function(list,index) return visit(prefix,list,index) end
end},{__index=getfenv()})
local d,k,u,n=setfenv(assert(loadstring(${JSON.stringify(source)})),env)()
for i,f in ipairs({d,k,u,n}) do
    local t=table.pack(f())
    local a={4,false,8,11}
    local b={8,false,12,12}
    assert(t.n==4 and t[2]==nil and t[4]==nil)
    assert(t[1]==(a[i] or nil) and t[3]==(b[i] or nil))
end
print(table.concat(order,"|"))
`);
      return execFileSync(vm,["-O"+profile[1],target],{encoding:"utf8",timeout:6000});
    };
    expect(run(result.source)).toBe(run(read("shape.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
