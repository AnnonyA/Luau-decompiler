import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
const read=(filename:string)=>readFileSync(new URL("./fixtures/native-opaque-type-interpolation/"+filename,import.meta.url));
it.each(["O0g1","O0g2","O1g2","O2g1","O2g2"])("renders only proved opaque type inspection as scalar interpolation (%s)",p=>{
  const file=p+".luauc",bytes=read(file);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    read("sha256.txt").toString().split("\n").find(line=>line.endsWith("  "+file))?.split(" ")[0]);
  const out=decompile(bytes,{opcodeEncoding:"official"});
  if(!out.ok)throw Error(out.error);
  expect(out.validation).toEqual([]);
  expect(out.source).toMatch(/return `type=\{\(?type\(\w+\)\)?\}`/);
  expect(out.source).toMatch(/return `field=\{\(?typeof\(\w+\.Value\)\)?\}`/);
  expect(out.source).toContain('"shadow=%*"');
  expect(out.source).not.toMatch(/`constant=\{/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-type-interp-"));
  try{
    const path=join(dir,"probe.luau");
    const run=(source:string)=>{
      writeFileSync(path,`
local e={}
local payload=setmetatable({}, {__index=function(_,key)
    table.insert(e,"get:"..key)
    return false
end})
local env=setmetatable({
    type=function(value) table.insert(e,"type:"..type(value)) return "T",nil,"extra" end,
    typeof=function(value) table.insert(e,"typeof:"..typeof(value)) return "Q",nil,"extra" end
}, {__index=getfenv()})
local api=setfenv(assert(loadstring(${JSON.stringify(source)})),env)()
local a=table.pack(api.first(payload))
local b=table.pack(api.field(payload))
local c=table.pack(api.constant())
local d=table.pack(api.shadow(function(v) table.insert(e,"shadow:"..tostring(v)) return "S",5 end, 7))
assert(a.n==1 and a[1]=="type=T" and b.n==1 and b[1]=="field=Q" and d.n==1 and d[1]=="shadow=S")
print(table.concat(e,","),c.n,c[1])
`);
      return execFileSync(vm,["-O"+p[1],path],{encoding:"utf8",timeout:6000});
    };
    expect(run(out.source)).toBe(run(read("probe.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
