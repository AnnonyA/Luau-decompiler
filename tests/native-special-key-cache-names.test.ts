import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-special-key-cache-names/"+name,import.meta.url));
it("pins the original and wrong-index cache controls",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,name]=row.split("  ");
    expect(createHash("sha256").update(read(name!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("distinguishes a tagged cached key from its index in %s",profile=>{
  const vm=process.env.LUVEX_NATIVE_LUAU;
  const dir=vm?mkdtempSync(join(tmpdir(),"luvex-native-special-key-cache-")):undefined;
  try{
    for(const selected of ["positive","negative"]){
      const result=decompile(read(selected+"-"+profile+".luauc"),{opcodeEncoding:"official"});
      if(!result.ok)throw new Error(result.error);
      expect(result.validation).toEqual([]);
      if(profile.endsWith("g2")) expect(result.source).toContain("local stored = registry[");
      else if(selected==="positive") expect(result.source).toContain("local key = keyCache[");
      else expect(result.source).not.toContain("local key = keyCache[");
      if(!vm||!dir)continue;
      const path=join(dir,"native.luau");
      const execute=(src:string)=>{
        writeFileSync(path,`
local make=assert(loadstring(${JSON.stringify(src)}))()
local a,b,x,y={},{},{},{}
local first=make(a,x)
local second=make(a,y)
local third=make(b,y)
local hit=make(x,b)
local count=0
local out=table.pack(first.apply(function(...)
  count+=1
  local args=table.pack(...)
  assert(args.n==5 and args[1]==a and args[2]==x and args[3]==nil and args[4]==5 and args[5]==nil)
  return nil, args[4], nil
end,nil,5,nil))
assert(count==1 and out.n==3 and out[1]==nil and out[2]==5 and out[3]==nil)
print(first==second,first==hit,first==third,second==third,first.type,first.kind,first.stage,out.n)
`);
        return execFileSync(vm,["-O"+profile[1],path],{encoding:"utf8",timeout:5000});
      };
      expect(execute(result.source)).toBe(execute(read(selected+".luau").toString()));
    }
  }finally{if(dir)rmSync(dir,{recursive:true,force:true});}
});
