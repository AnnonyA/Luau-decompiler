import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-published-usage-alias/"+name,import.meta.url));
it.each(["O0g2","O1g2","O2g2"])("links a published method diagnostic before replacing an impossible formal (%s)",profile=>{
  const native=read(profile+".luauc"),forged=read(profile+"-forged.luauc");
  for(const [filename,bytes] of [[profile+".luauc",native],[profile+"-forged.luauc",forged]] as const){
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(read("sha256.txt").toString().split("\n").find(row=>row.endsWith("  "+filename))?.split("  ")[0]);
  }
  // Only the two debug string bytes differ; the instruction words and
  // evaluated diagnostic strings are untouched.
  const bytes=Buffer.from(forged);
  for(const [before,after] of [["\x05while","\x05value"],["\x07bad-msg","\x07payload"]]){
    const i=bytes.indexOf(before);
    expect(i).toBeGreaterThan(0);
    bytes.write(after,i);
  }
  expect(bytes.equals(native)).toBe(true);
  const a=decompile(native,{opcodeEncoding:"official"}),b=decompile(forged,{opcodeEncoding:"official"});
  if(!a.ok||!b.ok)throw Error("expected correct fixture reconstruction");
  expect(a.validation).toEqual([]);
  expect(b.validation).toEqual([]);
  expect(a.source).toMatch(/function worker\(\w+, value\)/);
  expect(b.source).toMatch(/function worker\(\w+, entry\)/);
  expect(b.source).not.toMatch(/function other\(\w+, stale\)/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-export-alias-"));
  try{
    const run=(source:string)=>{
      const file=join(dir,"trace.luau");
      writeFileSync(file,`
local seen
local env=setmetatable({observe=function(x) assert(next(x)==nil) seen=x end},{__index=getfenv()})
local obj=setfenv(assert(loadstring(${JSON.stringify(source)})),env)()
assert(seen==obj and obj.Apply~=obj.Other and debug.info(obj.Apply,"n")=="worker")
local p=table.pack(obj:Apply("abc"))
assert(p.n==4 and p[1]=="abc" and p[2]==nil and p[3]==3 and p[4]==nil)
for _,fn in ipairs({obj.Apply,obj.Other}) do
    local ok,why=pcall(fn,obj,false)
    assert(not ok)
    print(why:match("Usage:.*"),p.n)
end
`);
      return execFileSync(vm,["-O"+profile[1],file],{encoding:"utf8",timeout:6000});
    };
    expect(run(b.source)).toBe(run(read("published.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
