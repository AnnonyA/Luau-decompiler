import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-asserted-parameter-labels/"+name,import.meta.url));
it("pins native assertions with a correct and an incorrect formal ordinal",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,name]=row.split("  ");
    expect(createHash("sha256").update(read(name!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("uses a retained label only for its verified formal in %s",profile=>{
  const result=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!result.ok)throw new Error(result.error);
  expect(result.validation).toEqual([]);
  expect(result.source).toMatch(/function positive\(repeatCount(?:[:,])/);
  expect(result.source).not.toMatch(/function negative\([^)]*wrongSlot/);
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-formal-text-"));
  try{
    const target=join(dir,"native.luau");
    const exec=(src:string)=>{
      writeFileSync(target,`
local a,b=assert(loadstring(${JSON.stringify(src)}))()
local calls=0
local function obs(n,x,y,z)
    calls+=1
    assert(n==2 and x==nil and z==nil)
    return nil,y,nil
end
local f=a(2,obs,nil,17)
local x,y=table.pack(f()),table.pack(b(2,obs))
assert(x.n==3 and x[1]==nil and x[2]==17 and x[3]==nil)
assert(y.n==3 and y[1]==nil and y[2]==nil and y[3]==nil)
local ok1,e1=pcall(a,"bad",obs)
local ok2,e2=pcall(b,"bad",obs)
assert(not ok1 and tostring(e1):find("Parameter #1 (repeatCount)",1,true))
assert(not ok2 and tostring(e2):find("Parameter #2 (wrongSlot)",1,true))
print(calls,x.n,y.n,ok1,ok2)
`);
      return execFileSync(vm,["-O"+profile[1],target],{encoding:"utf8",timeout:5000});
    };
    expect(exec(result.source)).toBe(exec(read("roster.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
it("preserves a genuine variadic entry label against disagreeing diagnostic text",()=>{
  const result=decompile(read("conflicting-O2g2.luauc"),{opcodeEncoding:"official"});
  if(!result.ok)throw new Error(result.error);
  const proto=result.module.prototypes.find(p=>p.debugName==="run")!;
  expect(proto.locals.some(l=>l.register===0&&l.startPc===1&&l.name==="actual")).toBe(true);
  expect(result.source).not.toMatch(/function run\(decoy\b/);
  expect(result.source).toContain("Parameter #1 (decoy)");
});
