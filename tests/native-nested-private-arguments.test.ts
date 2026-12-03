import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-nested-private-arguments/"+name,import.meta.url));
it("pins nested literal, externally shared, and effectful bytecode",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,name]=row.split("  ");
    expect(createHash("sha256").update(read(name!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("preserves nested constructor order and alias identity in %s",profile=>{
  const result=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!result.ok)throw new Error(result.error);
  expect(result.validation).toEqual([]);
  const [array,rest]=result.source.split("local function recordInput");
  const [dictionary]=rest!.split("local function liveAlias");
  if(profile.endsWith("g1")){
    expect(array).toMatch(/local array = \{/);
    expect(dictionary).toMatch(/local dictionary = \{/);
  }else expect(array).toContain("local payload =");
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-nested-args-"));
  try{
    const target=join(dir,"native.luau");
    const run=(src:string)=>{
      writeFileSync(target,`
local trace={}
local asset={}
local function consume(value,kind)
    table.insert(trace,kind)
    if kind=="array" then
        assert(value[1]~=value[2] and value[1][1]=="one" and value[2][2]==29)
        value[1][2]=77
        assert(value[2][2]==29)
    elseif kind=="record" then
        assert(value.header.tag=="ok" and value.value==13)
    elseif kind=="alias" then
        assert(value[1]==value[2]);value[1][1]="observed"
    else
        assert(kind=="effect" and value[1][1]=="called" and value[1][2]==2)
    end
    return value,nil,41,nil
end
local env=setmetatable({script={Parent={Consume=asset}},require=function(v)assert(v==asset);return consume end},{__index=getfenv()})
local a,b,c,d=setfenv(assert(loadstring(${JSON.stringify(src)})),env)()
local one,two=a();assert(one==two and one[1][2]==77)
local three,four=b();assert(three==four)
local five,child=c();assert(five[1]==child and child[1]=="observed")
local six,seven=d(function() table.insert(trace,"callback");return "called" end);assert(six==seven)
assert(table.concat(trace,",")=="array,record,alias,callback,effect")
print(table.concat(trace,","))
`);
      return execFileSync(vm,["-O"+profile[1],target],{encoding:"utf8",timeout:5000});
    };
    expect(run(result.source)).toBe(run(read("roster.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
