import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-named-scalar-export/"+name,import.meta.url));
it("pins named and open-result scalar export controls",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,name]=row.split("  ");
    expect(createHash("sha256").update(read(name!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("keeps singleton identity, calls, and result count in %s",profile=>{
  const vm=process.env.LUVEX_NATIVE_LUAU;
  const dir=vm?mkdtempSync(join(tmpdir(),"luvex-native-scalar-export-")):undefined;
  try{
    for(const name of ["symbol","relative","direct","foreign"]){
      const result=decompile(read(name+"-"+profile+".luauc"),{opcodeEncoding:"official"});
      if(!result.ok)throw new Error(result.error);
      expect(result.validation).toEqual([]);
      if(profile.endsWith("g1")&&name==="symbol")expect(result.source).toMatch(/local Token = Symbol\.named/);
      if(profile.endsWith("g1")&&name==="relative")expect(result.source).toMatch(/local Copy = require/);
      if(name==="direct"||name==="foreign")expect(result.source).not.toContain("local Token =");
      if(!vm||!dir)continue;
      const target=join(dir,"behavior.luau");
      const run=(src:string)=>{
        writeFileSync(target,`
local symbolSource,dictSource,strangerSource={},{},{}
local marker={}
local trace={}
local function maker(value)
    table.insert(trace,"named:"..value)
    return marker,nil,17,nil
end
local function dependency(ref)
    table.insert(trace,if ref==symbolSource then "Symbol" elseif ref==dictSource then "Copy" else "Stranger")
    if ref==dictSource then return marker,nil,28,nil end
    assert(ref==symbolSource or ref==strangerSource)
    return {named=maker}
end
local env=setmetatable({require=dependency,script={Parent={
    Symbol=symbolSource,Stranger=strangerSource,Parent={Dictionary={Copy=dictSource}}
}}},{__index=getfenv()})
local out=table.pack(setfenv(assert(loadstring(${JSON.stringify(src)})),env)())
assert(out[1]==marker)
if ${JSON.stringify(name)}=="direct" then
  assert(out.n==4 and out[2]==nil and out[3]==17 and out[4]==nil)
else
  assert(out.n==1)
end
print(out.n,table.concat(trace,","))
`);
        return execFileSync(vm,["-O"+profile[1],target],{encoding:"utf8",timeout:5000});
      };
      expect(run(result.source)).toBe(run(read(name+".luau").toString()));
    }
  }finally{if(dir)rmSync(dir,{recursive:true,force:true});}
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("preserves closure sites of exported tables in %s",profile=>{
  const vm=process.env.LUVEX_NATIVE_LUAU;
  const dir=vm?mkdtempSync(join(tmpdir(),"luvex-native-closure-export-")):undefined;
  try{
    for(const kind of ["closures","closures-captured"]){
      const output=decompile(read(kind+"-"+profile+".luauc"),{opcodeEncoding:"official"});
      if(!output.ok)throw new Error(output.error);
      expect(output.validation).toEqual([]);
      if(kind==="closures"&&!profile.startsWith("O0")){
        expect(output.source).toMatch(/local function passThrough\(/);
        expect(output.source).toMatch(/return \{[^}]+passThrough = passThrough/);
      }
      if(!vm||!dir)continue;
      const target=join(dir,"behavior.luau");
      const run=(src:string)=>{
        writeFileSync(target,`
local make=assert(loadstring(${JSON.stringify(src)}))
local a,b=make(),make()
local enabled=table.pack(a.enabled())
assert(enabled.n==3 and enabled[1]==19 and enabled[2]==nil and enabled[3]=="enabled" and a.disabled()==false)
local x,y,z=table.pack(a.passThrough(nil,7,nil)),table.pack(a.passThrough(nil,8,nil)),table.pack(b.passThrough(nil,9,nil))
local captured=${JSON.stringify(kind)}=="closures-captured"
if captured then
  assert(x.n==4 and y.n==4 and z.n==4 and x[1]==1 and y[1]==2 and z[1]==1 and x[3]==7 and x[4]==nil)
  assert(a.passThrough~=b.passThrough)
else
  assert(x.n==3 and y.n==3 and z.n==3 and x[1]==nil and x[2]==7 and x[3]==nil)
end
print(x.n,a.passThrough==b.passThrough,debug.info(a.passThrough,"n"))
`);
        return execFileSync(vm,["-O"+profile[1],target],{encoding:"utf8",timeout:5000});
      };
      expect(run(output.source)).toBe(run(read(kind+".luau").toString()));
    }
  }finally{if(dir)rmSync(dir,{recursive:true,force:true});}
});
