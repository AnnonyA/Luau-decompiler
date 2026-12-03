import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-captured-conditional-labels/"+name,import.meta.url));
it("pins conditional assignments captured by value and by reference",()=>{
  for(const line of read("sha256.txt").toString().trim().split("\n")){
    const [hash,name]=line.split("  ");
    expect(createHash("sha256").update(read(name!)).digest("hex")).toBe(hash);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("preserves recursive captures and nil arity in %s",profile=>{
  const vm=process.env.LUVEX_NATIVE_LUAU,dir=vm?mkdtempSync(join(tmpdir(),"luvex-native-captured-join-")):undefined;
  try{
    for(const name of ["captured","mutable"]){
      const output=decompile(read(name+"-"+profile+".luauc"),{opcodeEncoding:"official"});
      if(!output.ok)throw Error(output.error);
      expect(output.validation).toEqual([]);
      if(profile==="O2g2"){
        if(name==="captured")expect(output.source).toMatch(/local maxDepth = if/);
        else expect(output.source).not.toContain("local maxDepth = if");
      }
      if(!dir||!vm)continue;
      const file=join(dir,"probe.luau");
      const run=(source:string)=>{
        writeFileSync(file,`
local create=assert(loadstring(${JSON.stringify(source)}))()
for i=1,2 do
    local trace={}
    local sink=function(x) trace[#trace+1]=x end
    local fn,chain=create(if i==1 then 3 else false,sink)
    local a,b=table.pack(fn(0)),table.pack(fn(0))
    assert(a.n==4 and b.n==4 and a[2]==nil and b[4]==nil)
    assert(#chain==#trace and table.concat(chain,",")==table.concat(trace,","))
    print(i,a[1],a[3],b[1],b[3],table.concat(trace,","))
end
`);
        return execFileSync(vm,["-O"+profile[1],file],{encoding:"utf8",timeout:6000});
      };
      expect(run(output.source)).toBe(run(read(name+".luau").toString()));
    }
  }finally{if(dir)rmSync(dir,{recursive:true,force:true});}
});
