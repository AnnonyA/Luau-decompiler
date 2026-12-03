import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
const read=(filename:string)=>readFileSync(new URL("./fixtures/native-record-placeholder/"+filename,import.meta.url));
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("rejoins a private initializer but keeps an observed nil member (%s)",p=>{
  const file=p+".luauc",bytes=read(file);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    read("sha256.txt").toString().split("\n").find(line=>line.endsWith("  "+file))?.split(" ")[0]);
  const out=decompile(bytes,{opcodeEncoding:"official"});
  if(!out.ok)throw Error(out.error);
  expect(out.validation).toEqual([]);
  const attach=out.source.split(/local function separate\(/)[0]!;
  expect(attach).toMatch(/apply = function\(/);
  expect(attach).not.toMatch(/apply = nil|function \w+\.apply\(/);
  expect(out.source).toMatch(/observe\("before", \w+\)[\s\S]*function \w+\.apply\(/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-record-placeholder-"));
  try{
    const script=join(dir,"run.luau");
    const run=(src:string)=>{
      writeFileSync(script,`
local trace, last = {}, nil
local env=setmetatable({observe=function(mode, tag, value)
    if mode=="before" then
        assert(rawget(tag,"apply")==nil and tag.name=="sealed" and tag.kind=="observer")
        last=tag
        table.insert(trace,mode)
        return
    end
    table.insert(trace,mode)
    return value*2
end},{__index=getfenv()})
local attach,separate=setfenv(assert(loadstring(${JSON.stringify(src)})),env)()
local a=attach("a")
local b=attach("b")
assert(a==attach("a") and a~=b and a.apply~=b.apply and b.apply==attach("b").apply)
assert(debug.info(a.apply,"n")=="apply")
local t=separate("a")
assert(t==last and t~=a and t.apply~=a.apply)
local a1=table.pack(a.apply(3))
local t1=table.pack(t.apply(4))
assert(a1.n==4 and a1[1]=="a" and a1[2]==nil and a1[3]==6 and a1[4]==nil)
assert(t1.n==4 and t1[1]=="a" and t1[3]==8)
print(table.concat(trace,","),a1.n,a1[3],t1[3])
`);
      return execFileSync(vm,["-O"+p[1],script],{encoding:"utf8",timeout:6000});
    };
    expect(run(out.source)).toBe(run(read("shape.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
