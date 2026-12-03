import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
const read=(f:string)=>readFileSync(new URL("./fixtures/native-insert-closure-argument/"+f,import.meta.url));
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("rejoins a native private insert callback but not a mutable captured cell (%s)",p=>{
  const file=p+".luauc",bytes=read(file);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    read("sha256.txt").toString().split("\n").find(line=>line.endsWith("  "+file))?.split(" ")[0]);
  const out=decompile(bytes,{opcodeEncoding:"official"});
  if(!out.ok)throw Error(out.error);
  expect(out.validation).toEqual([]);
  const [fresh,shared]=out.source.split("local function shared");
  expect(fresh).toMatch(/table\.insert\)?\(\w+, function\(/);
  if(!p.startsWith("O0"))expect(shared).toMatch(/local \w+ = function\(/);
  expect(out.source).toMatch(/local function installed\(/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const d=mkdtempSync(join(tmpdir(),"luvex-native-insert-closure-"));
  try{
    const path=join(d,"run.luau");
    const run=(src:string)=>{
      writeFileSync(path,`
local observed,byClosure={},{}
local env=setmetatable({table=setmetatable({
    insert=function(t,fn)
        assert(type(fn)=="function" and #t==0)
        assert(debug.info(fn,"n")==((#observed==3) and "installed" or ""))
        table.insert(observed,fn)
        assert(byClosure[fn]==nil)
        byClosure[fn]=t
        table.insert(t,fn)
    end
}, {__index=table})}, {__index=getfenv()})
local fresh,shared,named=setfenv(assert(loadstring(${JSON.stringify(src)})),env)()
local a,b=fresh("same")
local c,d=fresh("same")
local e=shared("same")
local f=named("named")
assert(a==b and c==d and a~=c and a~=e and c~=e)
assert(byClosure[a]~=byClosure[c] and observed[1]==a and observed[2]==c and observed[3]==e and observed[4]==f)
for _,fn in ipairs({a,c,e,f}) do
    local packed=table.pack(fn(9))
    assert(packed.n==4 and packed[2]==nil and packed[3]==9 and packed[4]==1)
    print(packed[1],packed.n)
end
`);
      return execFileSync(vm,["-O"+p[1],path],{encoding:"utf8",timeout:6500});
    };
    expect(run(out.source)).toBe(run(read("probe.luau").toString()));
  }finally{rmSync(d,{recursive:true,force:true});}
});
