import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
const read=(name:string)=>readFileSync(new URL("./fixtures/native-for-tail-guards/"+name,import.meta.url));
const modes=["O0","O1","O2"].flatMap(opt=>["g1","g2"].flatMap(debug=>["positive","continue"].map(source=>({opt,debug,source}))));
it.each(modes)("retains for-tail evaluation in $source $opt $debug",({opt,debug,source})=>{
  const stem=source+"-"+opt+debug+".luauc",bytes=read(stem);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    read("sha256.txt").toString().split("\n").find(r=>r.endsWith("  "+stem))?.split(" ")[0]);
  const r=decompile(bytes,{opcodeEncoding:"official"});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  expect(r.source.includes("continue")).toBe(source==="continue");
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-loop-tail-guard-"));
  try{
    const script=join(dir,"probe.luau");
    const run=(text:string)=>{
      writeFileSync(script,`
local log = {}
local excluded = setmetatable({}, {__index=function(_,key)
    table.insert(log,"test:"..key)
    if key == 1 then return {} end
    if key == 2 then return false end
end})
local lib = setmetatable({}, {__index=function(_,key)
    assert(key=="insert")
    table.insert(log,"lookup")
    return function(t,v)
        table.insert(log,"insert:"..v)
        table.insert(t,v)
    end
end})
local filter = setfenv(assert(loadstring(${JSON.stringify(text)})),
    setmetatable({table=lib},{__index=getfenv()}))()
local out=filter({10,20,30},excluded)
assert(#out==2 and out[1]==20 and out[2]==30)
assert(table.concat(log,",")=="test:1,test:2,lookup,insert:20,test:3,lookup,insert:30")
print(table.concat(log,","))
`);
      return execFileSync(vm,["-"+opt,script],{cwd:dir,encoding:"utf8",timeout:6000});
    };
    expect(run(r.source)).toBe(run(read(source+".luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
