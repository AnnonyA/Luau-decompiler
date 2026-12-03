import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/exported-receiver-boundaries/"+name,import.meta.url));
it("pins the anonymous callback inside the uncalled direct export",()=>{
  for(const line of read("sha256.txt").toString().trim().split("\n")){
    const [hash,filename]=line.split("  ");
    expect(createHash("sha256").update(read(filename!)).digest("hex")).toBe(hash);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("keeps the renderer lookup before dynamic arguments in %s",profile=>{
  const result=decompile(read("renderer-"+profile+".luauc"),{opcodeEncoding:"official"});
  if(!result.ok)throw Error(result.error);
  expect(result.validation).toEqual([]);
  if(profile==="O2g2")expect(result.source).toContain("return renderer.draw(supply())");
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-exported-receiver-"));
  try{
    const path=join(dir,"probe.luau");
    const run=(source:string)=>{
      writeFileSync(path,`
local generation=0
local trace={}
local receiver=setmetatable({}, {__index=function(_,name)
    assert(name=="draw")
    local prior=generation
    trace[#trace+1]="lookup:"..prior
    return function(...)
        local args=table.pack(...)
        assert(args.n==3 and args[1]=="value" and args[2]==nil and args[3]==false)
        trace[#trace+1]="draw:"..prior
        return prior,nil,generation,nil
    end
end})
local create=assert(loadstring(${JSON.stringify(source)}))()
local dispatch=create(receiver)
local function supply()
    generation+=1
    trace[#trace+1]="supply:"..generation
    return "value",nil,false
end
local a,b=table.pack(dispatch(supply)),table.pack(dispatch(supply))
assert(a.n==4 and a[1]==0 and a[2]==nil and a[3]==1 and a[4]==nil)
assert(b.n==4 and b[1]==1 and b[2]==nil and b[3]==2 and b[4]==nil)
print(table.concat(trace,","))
`);
      return execFileSync(vm,["-O"+profile[1],path],{encoding:"utf8",timeout:6000});
    };
    expect(run(result.source)).toBe(run(read("renderer.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
