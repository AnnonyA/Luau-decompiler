import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/native-private-boolean-selection/${file}`,import.meta.url));
it("pins boolean selection and independently observable captured cell",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("preserves selected boolean, arity, user equality and captured state in %s",profile=>{
  const out=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!out.ok)throw new Error(out.error);
  expect(out.validation).toEqual([]);
  const [chosen,preserves]=out.source.split("local function preserves");
  expect(chosen).toContain("return if ");
  expect(preserves).toContain("function()");
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-private-boolean-selection-"));
  try{
    const path=join(dir,"native.luau");
    const execute=(src:string)=>{
      writeFileSync(path,`
local chosen,preserves=assert(loadstring(${JSON.stringify(src)}))()
local trace,token={},{}
local eq={__eq=function(x,y)
    table.insert(trace,"eq")
    return x.id==y.id
end}
local a,b=setmetatable({id=3},eq),setmetatable({id=3},eq)
local observed=true
local function inspect()
    table.insert(trace,"inspect")
    if observed=="fail" then error(token,0) end
    if observed then return false,nil,9 end
    return nil,9
end
local function result(wanted,...)
    local p=table.pack(chosen(...))
    assert(p.n==1 and p[1]==wanted)
end
result(true,true,a,b,inspect)
result(true,true,0/0,0/0,inspect)
result(false,true,0/0,3,inspect)
result(true,false,a,b,inspect)
observed=false
result(false,false,a,b,inspect)
observed="fail"
local ok,err=pcall(chosen,false,a,b,inspect)
assert(not ok and err==token)
local saved
local pass,readBack=preserves(a,b,function(f) saved=f; assert(f()) end)
assert(pass and saved==readBack and readBack())
local rejected,otherwise=preserves(1,2,function() error("unexpected call") end)
assert(rejected==false and otherwise()==false)
print(table.concat(trace,","))
`);
      return execFileSync(vm,["-O"+profile[1],path],{encoding:"utf8",timeout:5000});
    };
    expect(execute(out.source)).toBe(execute(read("observations.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
