import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
const read=(name:string)=>readFileSync(new URL(`./fixtures/native-declared-contract-roles/${name}`,import.meta.url));
it("pins matching guards, a split guard and a conflicting native label",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("accepts one formal per contract while preserving native scopes in %s",profile=>{
  const out=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!out.ok)throw new Error(out.error);
  expect(out.validation).toEqual([]);
  expect(out.source).toMatch(/local function assemble\([A-Za-z_][A-Za-z0-9_]*, children\)/);
  expect(out.source).toContain("local function widget(name)");
  expect(out.source).not.toMatch(/local function independent\([^)]*\bboth\b/);
  if(profile.endsWith("g2"))expect(out.source).toContain("local function canonical(realInput)");
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-contract-formal-roles-"));
  try{
    const path=join(dir,"native.luau");
    const run=(source:string)=>{
      writeFileSync(path,`
local assemble,widget,independent,canonical=assert(loadstring(${JSON.stringify(source)}))()
local marker={}
assert(assemble(true,marker)==marker and assemble(true,nil)==nil)
assert(assemble(false,4)==4 and widget("visible")=="visible")
local bad,why=pcall(assemble,true,false)
assert(not bad and why:find("must be a table or nil",1,true))
local x,y=independent(4,nil)
assert(x==4 and y==nil and canonical(marker)==marker)
local invalid,diagnostic=pcall(independent,4,marker)
assert(not invalid and diagnostic:find("must be a table or nil",1,true))
print(x, bad, invalid, widget("visible"))
`);
      return execFileSync(vm,["-O"+profile[1],path],{encoding:"utf8",timeout:6000});
    };
    expect(run(out.source)).toBe(run(read("observation.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
