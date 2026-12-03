import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-lexical-writes/"+name,import.meta.url));
it("pins one native lifetime and the genuine lexical-shadow control",()=>{
  for(const line of read("sha256.txt").toString().trim().split("\n")){
    const [sha,name]=line.split("  ");
    expect(createHash("sha256").update(read(name!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("keeps live assignment and separate captured lexical shadow in %s",profile=>{
  const vm=process.env.LUVEX_NATIVE_LUAU,dir=vm?mkdtempSync(join(tmpdir(),"luvex-native-lexical-writes-")):undefined;
  try{
    for(const name of ["renew","shadow"]){
      const result=decompile(read(name+"-"+profile+".luauc"),{opcodeEncoding:"official"});
      if(!result.ok)throw Error(result.error);
      expect(result.validation).toEqual([]);
      if(name==="renew"&&profile.endsWith("g2")){
        expect(result.source).toMatch(/\n +message = message:swap\(\)/);
        expect(result.source).toMatch(/\n +message = message:again\(\)/);
        expect(result.source.match(/local message =/g)).toHaveLength(1);
      }
      if(!dir||!vm)continue;
      const file=join(dir,"check.luau");
      const run=(src:string)=>{
        writeFileSync(file,`
local trace={}
local objects={}
local mt={__index=function(_,field)
    trace[#trace+1]="get:"..field
    return function(self)
        trace[#trace+1]="call:"..field..":"..self.name
        return objects[field], nil, "extra"
    end
end}
for _,key in {"base","edited","swap","again"} do
    objects[key]=setmetatable({name=key},mt)
end
local update=assert(loadstring(${JSON.stringify(src)}))()
for _,flag in {true,false} do
    local out=table.pack(update(function()
      trace[#trace+1]="from"
      return objects.base,nil,"other"
    end,function(before)
      assert(before==objects.base)
      trace[#trace+1]="edit"
      return objects.edited,nil,"other"
    end,flag))
    assert(out.n==4 and out[1]==objects.again and out[2]==nil and out[4]==nil)
    if ${JSON.stringify(name)}=="shadow" then
        assert(out[3]==(if flag then objects.edited else objects.base))
    else assert(out[3]==out[1]) end
    print(flag,out[1].name,out[3].name)
end
print(table.concat(trace,","))
`);
        return execFileSync(vm,["-O"+profile[1],file],{encoding:"utf8",timeout:5000});
      };
      expect(run(result.source)).toBe(run(read(name+".luau").toString()));
    }
  }finally{if(dir)rmSync(dir,{recursive:true,force:true});}
});
