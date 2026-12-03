import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-conditional-labels/"+name,import.meta.url));
it("pins the live source join and its metadata-stripped controls",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [hash,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(hash);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("recovers names only from a matching native join in %s",profile=>{
  const output=decompile(read("packet-"+profile+".luauc"),{opcodeEncoding:"official"});
  if(!output.ok)throw Error(output.error);
  expect(output.validation).toEqual([]);
  if(profile.endsWith("g1"))expect(output.source).not.toContain("auditPayload");
  if(profile==="O1g2"||profile==="O2g2")expect(output.source).toMatch(/local auditPayload = if[\s\S]*return auditPayload/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const d=mkdtempSync(join(tmpdir(),"luvex-conditional-labels-"));
  try{
    const file=join(d,"check.luau");
    const run=(source:string)=>{
      writeFileSync(file,`
local lookup,values=0,{}
local input=setmetatable({}, {__index=function(_,key)
    assert(key=="label");lookup+=1
    return "matched"
end})
local read=assert(loadstring(${JSON.stringify(source)}))()
local function observe(value) values[#values+1]=value end
assert(read(input,observe)==input)
assert(read(false,observe)==nil and read("skip",observe)==nil and read(nil,observe)==nil)
assert(lookup==1 and #values==1 and values[1]=="matched")
print(lookup,table.concat(values))
`);
      return execFileSync(vm,["-O"+profile[1],file],{encoding:"utf8",timeout:5000});
    };
    expect(run(output.source)).toBe(run(read("packet.luau").toString()));
  }finally{rmSync(d,{recursive:true,force:true});}
});
