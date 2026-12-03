import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(f:string)=>readFileSync(new URL(`./fixtures/native-private-template-records/${f}`,import.meta.url));
it("pins the original private and escaping constructor packets",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});

it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("preserves construction, exposure and errors in %s",profile=>{
  const out=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!out.ok)throw new Error(out.error);
  expect(out.validation).toEqual([]);
  const regular=out.source.split("local function escape")[0]!;
  expect(regular).toMatch(/last = [\w.]+\([^\n]+\),?\s*\}/);
  expect(regular).not.toMatch(/\.last\s*=/);
  expect(out.source.split("local function escape")[1]).toMatch(/\.last\s*=\s*[\w.]+\(/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-template-records-"));
  try {
    const file=join(dir,"native.luau");
    const run=(src:string)=>{
      writeFileSync(file,`
local configure=assert(loadstring(${JSON.stringify(src)}))()
local trace, marker, scope = {}, {}, {}
local function clock()
    table.insert(trace,"clock")
    return 13
end
local function maker(scopeArg, seed, arg)
    assert(scopeArg==scope)
    table.insert(trace,"maker:" .. seed)
    if seed=="fail" then error(marker,0) end
    if type(arg)=="function" then
        return arg(),nil,19
    end
    assert(arg.first==13 and arg.state=="idle" and arg.last==nil)
    arg.first=22
    return arg.seen,nil,17
end
local mt={__index={kind="record"}}
local build,escape=configure(maker,mt,clock)
local first=build(scope,"normal",function()
    table.insert(trace,"constructor")
    return 31
end)
assert(first.last==31 and first.first==13 and first.kind=="record" and first.scope==scope and #scope==1)
assert(first.seen~=first.soon and first.soon~=first.cache)
scope[1]()
assert(first.scope==nil)
local second=escape(scope,"exposed")
assert(second.first==22 and second.last==second.seen and getmetatable(second)==mt)
local ok,err=pcall(build,scope,"fail",function() error("not reached") end)
assert(not ok and err==marker and #scope==1)
print(table.concat(trace,","))
`);
      return execFileSync(vm,["-O"+profile[1],file],{encoding:"utf8",timeout:5000});
    };
    expect(run(out.source)).toBe(run(read("observations.luau").toString()));
  } finally {rmSync(dir,{recursive:true,force:true});}
});
