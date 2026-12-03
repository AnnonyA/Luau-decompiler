import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(name:string)=>readFileSync(new URL(`./fixtures/native-metamethod-role-names/${name}`,import.meta.url));
it("pins the installed and ordinary-record closures",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("recognizes installed metamethod roles in %s without changing call order",profile=>{
  const result=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!result.ok)throw new Error(result.error);
  expect(result.validation).toEqual([]);
  const [installed,ordinary]=result.source.split("local function ordinary");
  expect(installed).toMatch(/__index(?: = function)?\([^)]*, key\)/);
  expect(installed).toMatch(/__newindex(?: = function)?\([^)]*, key,/);
  expect(installed).toMatch(/__tostring(?: = function)?\(self\)/);
  expect(ordinary).not.toMatch(/__index(?: = function)?\([^)]*, key\)/);
  if(profile.endsWith("g2"))expect(ordinary).toContain("__index = function(owner, member)");
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-meta-roles-"));
  try{
    const path=join(dir,"native.luau");
    const run=(source:string)=>{
      writeFileSync(path,`
local create,ordinary=assert(loadstring(${JSON.stringify(source)}))()
local marker={}
local events={}
local function log(event,key) table.insert(events,event..":"..key) end
local target=create(log,marker)
assert(target.known==marker)
target.extra=marker
assert(tostring(target)=="tracked")
assert(target.extra==marker and rawget(target,"extra")==nil)
local record=ordinary(log)
assert(record.__index(target,"known")==marker)
assert(table.concat(events,"|")=="read:known|write:extra|string:tracked|read:extra|ordinary:known")
print(table.concat(events,"|"))
`);
      return execFileSync(vm,["-O"+profile[1],path],{encoding:"utf8",timeout:6000});
    };
    expect(run(result.source)).toBe(run(read("observation.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
