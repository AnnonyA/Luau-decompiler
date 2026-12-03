import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-statement-shapes/"+name,import.meta.url));
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("distinguishes original record and branch-result schedules in %s",profile=>{
  const filename=profile+".luauc",bytes=read(filename);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    read("sha256.txt").toString().split("\n").find(row=>row.endsWith("  "+filename))?.split("  ")[0]);
  const result=decompile(bytes,{opcodeEncoding:"official"});
  if(!result.ok)throw Error(result.error);
  expect(result.validation).toEqual([]);
  expect(result.source).toMatch(/function expression\([^\n]+\n\s+return if\s/);
  if(profile.startsWith("O0")){
    expect(result.source).toMatch(/local (\w+) = \{\}\s+\1\.mode = "split"\s+\1\.debug = false/);
    expect(result.source).toMatch(/function explicit\([^\n]+\n\s+if[\s\S]+?return \w+\.item/);
  }
  expect(result.source).toContain('{ mode = "literal", debug = false }');
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-statement-shapes-"));
  try{
    const run=(source:string)=>{
      const target=join(dir,"trace.luau");
      writeFileSync(target,`
local separate, reserved, explicit, expression, read=assert(loadstring(${JSON.stringify(source)}))()
local s,r=read()
assert(s==separate and r==reserved and s~=r and s.mode=="split" and s.debug==false and r.mode=="literal" and r.debug==false)
local trace={}
local marker={}
local a=setmetatable({},{__index=function(_,key) table.insert(trace,"a:"..key) return nil end})
local b=setmetatable({},{__index=function(_,key) table.insert(trace,"b:"..key) error(marker,0) end})
for _,f in ipairs({explicit,expression}) do
    local p=table.pack(f(false,a,b))
    assert(p.n==1 and p[1]==nil)
    local ok,e=pcall(f,{},a,b)
    assert(not ok and e==marker)
end
print(table.concat(trace,"|"))
`);
      return execFileSync(vm,["-O"+profile[1],target],{encoding:"utf8",timeout:6000});
    };
    expect(run(result.source)).toBe(run(read("shapes.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
