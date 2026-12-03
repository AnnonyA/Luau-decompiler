import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(name:string)=>readFileSync(new URL(`./fixtures/native-forwarded-result-pack-roles/${name}`,import.meta.url));

it("pins all authored native bytecodes",()=>{
  for (const line of read("sha256.txt").toString().trim().split("\n")){
    const [digest,name]=line.split("  ");
    expect(createHash("sha256").update(read(name!)).digest("hex")).toBe(digest);
  }
});

it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("preserves forwarded packets and uses only proven roles in %s",profile=>{
  const result=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!result.ok)throw new Error(result.error);
  expect(result.validation).toEqual([]);
  const [positive,tail]=result.source.split("local function shifted");
  const [negative,unwrap]=tail!.split("local function invoke");
  expect(positive).toContain("return argsLength, args");
  expect(negative).not.toMatch(/\b(?:argsLength|args)\b/);
  if(profile.endsWith("g2"))expect(negative).toContain("return total, payload");
  expect(unwrap).toContain("local resultLength, result = pack(object:_unwrap())");
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-forwarded-pack-roles-"));
  try{
    const path=join(dir,"native.luau");
    const run=(source:string)=>{
      writeFileSync(path,`
local forward,shifted,invoke=assert(loadstring(${JSON.stringify(source)}))()
local marker={}
local calls=0
local function dispatch(receiver)
    calls+=1
    receiver(nil,marker,false,nil)
end
local n,args=forward(dispatch)
assert(n==4 and args[1]==nil and args[2]==marker and args[3]==false and args[4]==nil)
local shiftedLength,shiftedArgs=shifted(dispatch)
assert(shiftedLength==5 and shiftedArgs[2]==marker and shiftedArgs[3]==false)
local object={}
function object:_unwrap()
    assert(self==object)
    calls+=1
    return nil,marker,nil
end
local packet=table.pack(invoke(object))
assert(packet.n==4 and packet[1]==3 and packet[2]==nil and packet[3]==marker and packet[4]==nil)
local ok,problem=pcall(forward,function(dispatcher)
    dispatcher(marker)
    error(marker,0)
end)
assert(not ok and problem==marker)
print(n,shiftedLength,packet.n,calls,ok)
`);
      return execFileSync(vm,["-O"+profile[1],path],{encoding:"utf8",timeout:6000});
    };
    expect(run(result.source)).toBe(run(read("observation.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
