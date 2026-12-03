import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/native-relative-search-bound-names/${file}`,import.meta.url));
it("pins both matching and mismatched relative-index collections",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("preserves the optional start and its exact collection in %s",profile=>{
  const yes=decompile(read(`positive-${profile}.luauc`),{opcodeEncoding:"official"});
  const no=decompile(read(`negative-${profile}.luauc`),{opcodeEncoding:"official"});
  if(!yes.ok)throw new Error(yes.error);if(!no.ok)throw new Error(no.error);
  expect(yes.validation).toEqual([]);expect(no.validation).toEqual([]);
  if(profile.endsWith("g1")){
    expect(yes.source).toContain("local length = #array");
    expect(yes.source).toMatch(/table\.find\)?\(array, value, from\)/);
    expect(no.source).not.toContain("local length");
    expect(no.source).not.toMatch(/, from\)/);
  }else{
    expect(yes.source).toContain("local size = #items");
    expect(yes.source).toMatch(/table\.find\)?\(items, needle, start\)/);
  }
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-relative-search-"));
  try{
    const path=join(dir,"native.luau");
    const execute=(positive:string,negative:string)=>{
      writeFileSync(path,`
local a=assert(loadstring(${JSON.stringify(positive)}))()
local b=assert(loadstring(${JSON.stringify(negative)}))()
local array,other={7,9,7,10},{21,22}
assert(a(array,7)==1 and a(array,7,false)==1 and a(array,7,2)==3)
assert(a(array,7,-1)==3 and a(array,7,0)==nil and b(array,other,7,-1)==1)
assert(a(array,10,-1)==4 and b(array,other,10,-1)==4)
print("relative")
`);
      return execFileSync(vm,["-O"+profile[1],path],{encoding:"utf8",timeout:5000});
    };
    expect(execute(yes.source,no.source)).toBe(execute(read("positive.luau").toString(),read("negative.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
