import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {analyzeBindings} from "../src/analysis/Bindings.js";
import {ident} from "../src/ast/Ast.js";
import {decompile} from "../src/decompile.js";
import {restoreDebugShadowNames} from "../src/reconstruct/DebugShadowNames.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-debug-global-shadow/"+name,import.meta.url));
it("pins the typed debug table, stripped variants and authored control",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [hash,name]=row.split("  ");
    expect(createHash("sha256").update(read(name!)).digest("hex")).toBe(hash);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("preserves the unrelated global next in %s",profile=>{
  const result=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!result.ok)throw new Error(result.error);
  expect(result.validation).toEqual([]);
  if(profile.endsWith("g2")) expect(result.source).toMatch(/local next = \w+\.next/);
  expect(result.source).toMatch(/return next\(\w+\)/);
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-debug-shadow-"));
  try{
    const output=join(dir,"native.luau");
    const run=(src:string)=>{
      writeFileSync(output,`
local tail, calls = {}, 0
local root={next={next=tail}}
local function observed(data)
  assert(data==root)
  calls+=1
  return "sentinel",nil,17,nil
end
local env=setmetatable({next=observed},{__index=getfenv()})
local caller, walker=setfenv(assert(loadstring(${JSON.stringify(src)})),env)()
local r=table.pack(caller(root))
assert(r.n==4 and r[1]=="sentinel" and r[2]==nil and r[3]==17 and r[4]==nil)
local stop=table.pack(walker(root))
assert(stop.n==2 and stop[1]==tail and stop[2]==nil and calls==1)
print(r.n,stop.n,calls)
`);
      return execFileSync(vm,["-O"+profile[1],output],{encoding:"utf8",timeout:5_000});
    };
    expect(run(result.source)).toBe(run(read("roster.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
it("rejects capturing a genuine global read or write even with authentic raw label",()=>{
  for(const write of [false,true]){
    const result=decompile(read("O2g2.luauc"),{opcodeEncoding:"official"});
    if(!result.ok)throw new Error(result.error);
    const descriptor=analyzeBindings(result.ast.body).bindings.find(b=>b.declaration.kind==="local"&&b.declaration.definition?.debugName==="next");
    if(!descriptor||descriptor.declaration.kind!=="local")throw new Error("absent origin");
    descriptor.declaration.names[0]="next2";
    for(const r of [...descriptor.reads,...descriptor.writes])r.node.name="next2";
    const after=descriptor.scope.statements.findIndex(s=>s===descriptor.declaration)+1;
    descriptor.scope.statements.splice(after,0,write?
      {kind:"assign",targets:[ident("next")],values:[ident("target")]}:
      {kind:"expression-stmt",expression:{kind:"call",callee:ident("next"),args:[ident("target")]}});
    // Use the same exact native prototype as the passing reconstruction.
    restoreDebugShadowNames(result.ast,result.module,result.module);
    expect(descriptor.declaration.names[0]).toBe("next2");
  }
});
