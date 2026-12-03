import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/native-nil-declarations/${file}`,import.meta.url));
it("pins native named nil slots and a read/capture control",()=>{
 for(const line of read("sha256.txt").toString().trim().split("\n")){
  const [sha,file]=line.split("  ");
  expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
 }
});
it.each(["O0g1","O0g2","O1g2","O2g2"])("preserves only names that the native initialization actually contains in %s",profile=>{
 for(const kind of ["unused","observed"] as const){
  const bytes=read(`${kind}-${profile}.luauc`);
  const result=decompile(bytes,{opcodeEncoding:"official"});
  if(!result.ok)throw Error("decompilation failed");
  expect(result.validation).toEqual([]);
  if(kind==="unused"){
    if(profile==="O0g2"){
      expect(result.source).toMatch(/^local disabledProvider = nil\nlocal openHook = nil/m);
      const pruned=decompile(bytes,{opcodeEncoding:"official",keepDeadFunctions:false});
      if(pruned.ok)expect(pruned.source).not.toContain("disabledProvider");
    }else expect(result.source).not.toMatch(/local disabledProvider/);
  }
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)continue;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-nil-"));
  try{
   const run=(src:string)=>{
    const file=join(dir,"test.luau");
    writeFileSync(file,`
local invoke=assert(loadstring(${JSON.stringify(src)}))()
local token={}
local a=table.pack(invoke(nil,token,nil))
assert(a.n==${kind==="observed"?4:3} and a[1]==nil and a[${kind==="observed"?3:2}]==token and a[a.n]==nil)
print(a.n)
`);
    return execFileSync(vm,["-O0",file],{encoding:"utf8",timeout:5000});
   };
   expect(run(result.source)).toBe(run(read(kind+".luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
 }
});

it("keeps a dead module local distinct from nested same-spelled parameters and captures",()=>{
 const result=decompile(read("shadowed-O0g2.luauc"),{opcodeEncoding:"official"});
 if(!result.ok)throw Error(result.error);
 expect(result.validation).toEqual([]);
 expect(result.source).toMatch(/^local provider = nil\b/m);
 const vm=process.env.LUVEX_NATIVE_LUAU;
 if(!vm)return;
 const dir=mkdtempSync(join(tmpdir(),"luvex-native-nil-shadow-"));
 try{
  for(const [index,source] of [read("shadowed.luau").toString(),result.source].entries()){
   const script=join(dir,`shadow-${index}.luau`);
   writeFileSync(script,`
local token = {}
local call = assert(loadstring(${JSON.stringify(source)}))()
local packed = table.pack(call(token, nil, 4, nil))
assert(packed.n == 5 and packed[1] == token and packed[2] == "inner" and
  packed[3] == nil and packed[4] == 4 and packed[5] == nil)
`);
   expect(execFileSync(vm,["-O0",script],{encoding:"utf8",timeout:5000})).toBe("");
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
it("rejects a same-spelled bytecode hint if restoring it would shadow a global",async()=>{
 const {decodeOnly}=await import("../src/decompile.js");
 const {block,chunk,ident}=await import("../src/ast/Ast.js");
 const {recoverNativeNilDeclarations}=await import("../src/reconstruct/NativeNilDeclarations.js");
 const decoded=decodeOnly(read("free-global-O0g2.luauc"),{opcodeEncoding:"official"});
 const raw=decoded.module;
 if(!raw)throw Error("decode failed");
 const p=raw.prototypes[raw.mainProtoId]!;
 const original=p.locals.find(l=>l.name==="placeholder");
 expect(original).toBeDefined();
 const modified={...raw,prototypes:raw.prototypes.map(q=>q===p?{
   ...q,locals:q.locals.map(l=>l===original?{...l,name:"provider"}:l),
 }:q)};
 const ast=chunk([{kind:"return",values:[{kind:"function-expr",params:[],isVararg:false,
  body:block([{kind:"return",values:[ident("provider")]}])}]}]);
 expect(recoverNativeNilDeclarations(ast,modified)).toBe(ast);
});
