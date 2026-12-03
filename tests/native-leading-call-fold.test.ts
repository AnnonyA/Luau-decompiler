import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-leading-call-fold/"+name,import.meta.url));
it("pins compiler output for the native movement witness and effectful control",()=>{
  for(const entry of read("sha256.txt").toString().trim().split("\n")){
    const [sha,name]=entry.split("  ");
    expect(createHash("sha256").update(read(name!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("keeps the initial lookup before effectful arguments in %s",profile=>{
  const result=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!result.ok)throw new Error(result.error);
  expect(result.validation).toEqual([]);
  const [positive,negative]=result.source.split("local function negative");
  expect(positive).not.toMatch(/local \w+ = observe/);
  expect(negative).toMatch(/local \w+ = observe/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-leading-call-fold-"));
  try{
    const outfile=join(dir,"run.luau");
    const run=(src:string)=>{
      writeFileSync(outfile,`
local trace, env, current = {}, nil, nil
local function target(label)
  return function(...)
    local args=table.pack(...)
    if type(args[1])=="table" then
      assert(args.n==3 and args[1][1]==2 and args[1][2]==3 and args[1][3]==9 and args[2]==nil and args[3]==13)
    else
      assert(args.n==3 and args[1]==nil and (args[2]==11 or args[2]==12) and args[3]==nil)
    end
    table.insert(trace,label..":"..tostring(args[2]))
    return {result={emit=function(event) table.insert(trace,event) end}}
  end
end
local function initial()
  current=target("initial")
end
initial()
env=setmetatable({}, {__index=function(_,key)
  if key=="observe" then table.insert(trace,"lookup");return current end
  return getfenv()[key]
end})
local p,n=setfenv(assert(loadstring(${JSON.stringify(src)})),env)()
p(function(t)
  assert(#t==3 and t[1]==2 and t[2]==3 and t[3]==4)
  table.insert(trace,"arg")
  current=target("changed")
  return nil,11,nil
end)
initial()
n(function()
  table.insert(trace,"table-field")
  current=target("changed")
  return 9
end)
print(table.concat(trace,","))
`);
      return execFileSync(vm,["-O"+profile[1],outfile],{encoding:"utf8",timeout:5000});
    };
    expect(run(result.source)).toBe(run(read("roster.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
