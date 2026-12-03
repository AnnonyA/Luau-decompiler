import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/lifecycle-destructor/${file}`,import.meta.url));
it("pins both ownership cases and the original debug name",()=>{
  for(const line of read("sha256.txt").toString().trim().split("\n")){
    const [hash,name]=line.split("  ");
    expect(createHash("sha256").update(read(name!)).digest("hex")).toBe(hash);
  }
});
it.each(["recover","separate","native"] as const)("labels only the stripped callback invalidating the same receiver: %s",kind=>{
  const output=decompile(read(kind+".luauc"),{opcodeEncoding:"official"});
  if(!output.ok)throw Error("decompilation failed");
  expect(output.validation).toEqual([]);
  expect(output.source).toMatch(kind==="recover"?/local destroy = function/:/local oldestTask = function/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-destructor-role-"));
  try{
    const run=(src:string)=>{
      const file=join(dir,"run.luau");
      writeFileSync(file,`
local build = assert(loadstring(${JSON.stringify(src)}))()
local list, other = {}, {scope = true}
local state = build(list, other)
assert(state.scope == list and #list==1 and state.oldestTask==list[1])
state.oldestTask()
if ${kind==="separate"} then
    assert(other.scope==nil and state.scope==list)
else
    assert(other.scope==true and state.scope==nil)
end
print("same closure, ordered cleanup, correct receiver")
`);
      return execFileSync(vm,["-O0",file],{encoding:"utf8",timeout:5000});
    };
    expect(run(output.source)).toBe(run(read(kind+".luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
