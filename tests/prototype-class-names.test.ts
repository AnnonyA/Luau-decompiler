import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/prototype-class/${file}`,import.meta.url));
it("pins both dispatch paths and the native spelling",()=>{
  for(const line of read("sha256.txt").toString().trim().split("\n")){
    const [hash,name]=line.split("  ");
    expect(createHash("sha256").update(read(name!)).digest("hex")).toBe(hash);
  }
});
it.each(["recover","separate","native"] as const)("labels the actual prototype without changing method capture: %s",kind=>{
  const output=decompile(read(kind+".luauc"),{opcodeEncoding:"official"});
  if(!output.ok)throw Error("decompilation failed");
  expect(output.validation).toEqual([]);
  if(kind==="recover"){
    expect(output.source).toMatch(/local class =/);
    expect(output.source).toMatch(/function class:read\(/);
    expect(output.source).toContain("class.offset");
  }else{
    expect(output.source).not.toMatch(/local class =/);
    if(kind==="native")expect(output.source).toMatch(/function layout:read\(/);
  }
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-class-role-"));
  try{
    const run=(src:string)=>{
      const file=join(dir,"run.luau");
      writeFileSync(file,`
local build = assert(loadstring(${JSON.stringify(src)}))()
local a,b = build(3),build(7)
assert(a~=b and getmetatable(a)==getmetatable(b))
if ${kind==="separate"} then
    assert(a.read==nil and a.offset==99)
else
    assert(a.read==b.read and a:read()==5 and b:read()==9)
    getmetatable(a).__index.offset=4
    assert(a:read()==7 and b:read()==11)
end
print("same dispatch, receiver and capture")
`);
      return execFileSync(vm,["-O0",file],{encoding:"utf8",timeout:5000});
    };
    expect(run(output.source)).toBe(run(read(kind+".luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
