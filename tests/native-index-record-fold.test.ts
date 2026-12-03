import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-index-record-fold/"+name,import.meta.url));
it("pins the nested template and separately observable method table",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,name]=row.split("  ");
    expect(createHash("sha256").update(read(name!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("preserves native method names and identity in %s",profile=>{
  const vm=process.env.LUVEX_NATIVE_LUAU;
  const d=vm?mkdtempSync(join(tmpdir(),"luvex-native-index-record-")):undefined;
  try{
    for(const selected of ["positive","negative"]){
      const output=decompile(read(selected+"-"+profile+".luauc"),{opcodeEncoding:"official"});
      if(!output.ok)throw new Error(output.error);
      expect(output.validation).toEqual([]);
      if(selected==="negative")expect(output.source).not.toContain("__index = {");
      else expect(output.source).toMatch(/__index = \{\s*ready = true/);
      if(!vm||!d)continue;
      const target=join(d,"behavior.luau");
      const run=(src:string)=>{
        writeFileSync(target,`
local mk, outside=assert(loadstring(${JSON.stringify(src)}))()
local a,b=mk(),mk()
local private=getmetatable(a).__index
assert(a~=b and a.visit==b.visit and a.verify==b.verify and getmetatable(b).__index==private)
assert(private.ready and private.code==17)
assert(outside==nil or private==outside)
local calls=0
local out=table.pack(a:visit(function(who,...)
  calls+=1
  local x=table.pack(...)
  assert(who==a and x.n==3 and x[1]==nil and x[2]==32 and x[3]==nil)
  return nil,x[2],nil
end,nil,32,nil))
local yes,code=b:verify()
assert(calls==1 and out.n==3 and out[1]==nil and out[2]==32 and out[3]==nil and yes and code==17)
print(debug.info(a.visit,"n"),debug.info(a.verify,"n"),outside~=nil,out.n)
`);
        return execFileSync(vm,["-O"+profile[1],target],{encoding:"utf8",timeout:5000});
      };
      expect(run(output.source)).toBe(run(read(selected+".luau").toString()));
    }
  }finally{if(d)rmSync(d,{recursive:true,force:true});}
});
