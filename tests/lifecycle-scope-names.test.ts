import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/lifecycle-scope/${file}`,import.meta.url));
it("pins the scope lifecycle and distinct-object controls",()=>{
  for(const line of read("sha256.txt").toString().trim().split("\n")){
    const [hash,name]=line.split("  ");
    expect(createHash("sha256").update(read(name!)).digest("hex")).toBe(hash);
  }
});
it.each(["recover","separate","native"] as const)("labels only the stripped formal shared by both lifecycle observations: %s",kind=>{
  const output=decompile(read(kind+".luauc"),{opcodeEncoding:"official"});
  if(!output.ok)throw Error("decompilation failed");
  expect(output.validation).toEqual([]);
  expect(output.source).toMatch(kind==="recover"?/function build\(scope\)/:/function build\(list[,)]/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-scope-role-"));
  try{
    const run=(src:string)=>{
      const file=join(dir,"run.luau");
      writeFileSync(file,`
local build = assert(loadstring(${JSON.stringify(src)}))()
local list, other = {}, {}
local state = build(list, other)
assert(state.scope == ${kind==="separate"?"other":"list"})
assert(#list==1 and type(list[1])=="function" and #other==0)
list[1]()
assert(state.scope==nil)
print("identity,cleanup,scope cleared")
`);
      return execFileSync(vm,["-O0",file],{encoding:"utf8",timeout:5000});
    };
    expect(run(output.source)).toBe(run(read(kind+".luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
