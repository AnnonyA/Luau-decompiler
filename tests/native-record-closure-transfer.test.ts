import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-record-closure-transfer/"+name,import.meta.url));
it("pins the native record creation and the genuine early observation",()=>{
  for(const line of read("sha256.txt").toString().trim().split("\n")){
    const [sha,name]=line.split("  ");
    expect(createHash("sha256").update(read(name!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("keeps native closure cells, identity and result packs in %s",profile=>{
  const vm=process.env.LUVEX_NATIVE_LUAU,dir=vm?mkdtempSync(join(tmpdir(),"luvex-native-record-closure-transfer-")):undefined;
  try{
    for(const name of ["lifetime","real-scope"]){
      const result=decompile(read(name+"-"+profile+".luauc"),{opcodeEncoding:"official"});
      if(!result.ok)throw Error(result.error);
      expect(result.validation).toEqual([]);
      if(name==="lifetime"){
        expect(result.source).toMatch(/apply = function\(/);
        expect(result.source).toMatch(/:Connect\(function\(/);
      }else{
        expect(result.source).toMatch(/observe\(\w+, \w+\.apply\)[\s\S]*function \w+\.apply\(/);
        expect(result.source).toMatch(/observe\(\w+, \w+\)[\s\S]*:Connect\(\w+\)/);
      }
      if(!dir||!vm)continue;
      const file=join(dir,"run.luau");
      const run=(src:string)=>{
        writeFileSync(file,`
local trace={}
local remembered=nil
local function observe(first,second)
    if type(first)=="table" then assert(second==nil and rawget(first,"apply")==nil)
    else assert(type(first)=="function" and type(second.apply)=="function"); remembered=first end
    table.insert(trace,"observe:"..type(first))
end
local event=setmetatable({},{
    __index=function(_,key)
        table.insert(trace,"event:"..key)
        return function(_,callback)
            table.insert(trace,"callback:"..debug.info(callback,"n"))
            if remembered then assert(remembered==callback) end
            -- Two open returns select table.insert's index+value overload.
            return 1,callback
        end
    end,
})
local source=setmetatable({}, {__index=function(_,key) table.insert(trace,"source:"..key);return event end})
local env=setmetatable({observe=observe},{__index=getfenv()})
local attach=setfenv(assert(loadstring(${JSON.stringify(src)})),env)()
local a,b,d=attach("a"),attach("a"),attach("d")
local same=a==b
assert(same==(${JSON.stringify(name)}=="lifetime") and a~=d)
local left,right,cross={},{},{}
a.apply(left,source)
a.apply(right,source)
d.apply(cross,source)
assert(left[1]~=right[1] and left[1]~=cross[1] and b.apply~=d.apply)
local x,y,z=table.pack(left[1](3)),table.pack(right[1](5)),table.pack(cross[1](7))
assert(x.n==4 and y.n==4 and z.n==4 and x[2]==nil and x[4]==nil and z[4]==nil)
assert(x[1]=="a" and y[1]=="a" and z[1]=="d" and x[3]==3 and y[3]==8 and z[3]==15)
print(same,x.n,y.n,z.n,x[3],y[3],z[3],table.concat(trace,","))
`);
        return execFileSync(vm,["-O"+profile[1],file],{encoding:"utf8",timeout:6000});
      };
      expect(run(result.source)).toBe(run(read(name+".luau").toString()));
    }
  }finally{if(dir)rmSync(dir,{recursive:true,force:true});}
});
