import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
const read=(file:string)=>readFileSync(new URL(`./fixtures/native-validator-formal-names/${file}`,import.meta.url));
it("pins the optional-table validator bytecode",()=>{
  for(const line of read("sha256.txt").toString().trim().split("\n")){
    const [sha,file]=line.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g2","O1g1","O1g2","O2g1","O2g2"])("requires the same subject in both validations in %s",profile=>{
  const out=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!out.ok)throw new Error(out.error);
  expect(out.validation).toEqual([]);
  expect(out.source).toMatch(/local function validate\([A-Za-z_][A-Za-z0-9_]*, configs\)/);
  expect(out.source).not.toMatch(/local function independent\([^)]*\bsubject\b/);
  if(profile.endsWith("g2"))expect(out.source).toContain("local function independent(enabled, settings, different)");
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-validator-formal-names-"));
  try{
    const path=join(dir,"native.luau");
    const run=(src:string)=>{
      writeFileSync(path,`
local validate,independent=assert(loadstring(${JSON.stringify(src)}))()
local a=table.pack(validate(true,nil))
local b=table.pack(validate(true,42))
local c=table.pack(validate(true,{bad=true}))
local d=table.pack(independent(true,{bad=true},{mode="ok"}))
local e=table.pack(independent(true,{mode="ok"},{bad=true}))
assert(a.n==2 and a[1] and a[2]=="")
assert(b.n==2 and not b[1] and b[2]:find("number",1,true))
assert(c.n==2 and not c[1] and c[2]:find("'bad'",1,true))
assert(d.n==2 and d[1] and d[2]=="")
assert(e.n==2 and not e[1] and e[2]:find("'bad'",1,true))
print(a[2], b[2], c[2], d[2], e[2])
`);
      return execFileSync(vm,["-O"+profile[1],path],{encoding:"utf8",timeout:5000});
    };
    expect(run(out.source)).toBe(run(read("observation.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
