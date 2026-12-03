import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
import {Opcode} from "../src/decode/Opcode.js";
import {nativeVarargTableLabel} from "../src/reconstruct/DebugShadowNames.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-vararg-table-names/"+name,import.meta.url));
it("pins the two independent vararg packets and their compiler bytes",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [hash,name]=row.split("  ");
    expect(createHash("sha256").update(read(name!)).digest("hex")).toBe(hash);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("uses only the actual debug scope after an open table fill in %s",profile=>{
  const result=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!result.ok)throw new Error(result.error);
  expect(result.validation).toEqual([]);
  if(profile.endsWith("g2")){
    expect(result.source).toContain("local sealedItems = { ... }");
  }else expect(result.source).not.toMatch(/local (sealedItems|otherPacket)\b/);
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const d=mkdtempSync(join(tmpdir(),"luvex-native-vararg-table-"));
  try{
    const target=join(d,"behavior.luau");
    const run=(src:string)=>{
      writeFileSync(target,`
local make,counted=assert(loadstring(${JSON.stringify(src)}))()
local packet
local calls=0
local f=make(function(v,t,z)
    assert(z==nil and t[1]==nil and t[2]==17 and t[3]==nil and t[4]==9 and t[5]==nil)
    calls+=1
    if packet then assert(packet==t) else packet=t end
    return v,nil,t[4],nil
end,nil,17,nil,9,nil)
local a,b=table.pack(f(2)),table.pack(f(1))
assert(a.n==4 and a[1]==17 and a[2]==nil and a[3]==9 and a[4]==nil)
assert(b.n==4 and b[1]==nil and b[4]==nil and calls==2)
local n,other=counted(nil,17,nil,9,nil)
assert(n==5 and other~=packet and other[2]==17 and other[4]==9)
print(a.n,b.n,n,calls)
`);
      return execFileSync(vm,["-O"+profile[1],target],{encoding:"utf8",timeout:5_000});
    };
    expect(run(result.source)).toBe(run(read("roster.luau").toString()));
  }finally{rmSync(d,{recursive:true,force:true});}
});
it("does not borrow the debug label of a separate lifetime in the same slot",()=>{
  const result=decompile(read("O2g2.luauc"),{opcodeEncoding:"official"});
  if(!result.ok)throw new Error(result.error);
  const proto=result.module.prototypes.find(p=>p.locals.some(l=>l.name==="sealedItems"))!;
  const label=proto.locals.find(l=>l.name==="sealedItems")!;
  const alloc=proto.instructions.find(i=>i.opcode===Opcode.NEWTABLE&&i.a===label.register)!;
  expect(nativeVarargTableLabel(proto,alloc.pc,alloc.a)).toBe("sealedItems");
  expect(nativeVarargTableLabel({...proto,locals:proto.locals.map(l=>l===label?{...l,startPc:l.startPc+1}:l)},alloc.pc,alloc.a)).toBeUndefined();
});
