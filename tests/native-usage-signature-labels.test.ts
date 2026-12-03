import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-usage-signature-labels/"+name,import.meta.url));
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("checks the ordinal and real data flow in the usage signature (%s)",profile=>{
  const filename=profile+".luauc",bytes=read(filename);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    read("sha256.txt").toString().split("\n").find(row=>row.endsWith("  "+filename))?.split("  ")[0]);
  const result=decompile(bytes,{opcodeEncoding:"official"});
  if(!result.ok)throw Error(result.error);
  expect(result.validation).toEqual([]);
  expect(result.source).toMatch(/function \w+[.:]Encode\((?:\w+, )?payload\)/);
  expect(result.source).toMatch(/function \w+[.:]Together\((?:\w+, )?leftPart, middlePart, finalPart\)/);
  if(profile.endsWith("g1"))expect(result.source).not.toMatch(/function \w+[.:]Reordered\([^)]*\bonePart\b/);
  if(profile.endsWith("g1"))expect(result.source).not.toMatch(/function \w+[.:]Misleading\([^)]*\bdecoy\b/);
  else expect(result.source).not.toMatch(/function \w+[.:]Disagrees\([^)]*\bstaleLabel\b/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-usage-signature-"));
  try{
    const run=(source:string)=>{
      const target=join(dir,"native.luau");
      writeFileSync(target,`
local api = assert(loadstring(${JSON.stringify(source)}))()
local identity = {}
local encoded = table.pack(api.Encode(identity, "hello"))
assert(encoded.n==4 and encoded[1]==identity and encoded[2]==nil and encoded[3]=="hello" and encoded[4]==nil)
local _, joined = api.Together(identity, "a", "b", "c")
assert(joined=="abc")
local checked = table.pack(api.Misleading(identity, false, "hello"))
assert(checked.n==4 and checked[1]==identity and checked[2]==false and checked[3]=="hello" and checked[4]==nil)
for _, datum in ipairs({{api.Encode, 4}, {api.Misleading, "correct type but wrong slot", 4}, {api.Disagrees, "x"}, {api.Together, "a", true, "c"}, {api.Reordered, "a", "b", false}}) do
    local ok, err = pcall(datum[1], identity, table.unpack(datum, 2))
    assert(not ok)
    print(tostring(err):match("Usage:.*"))
end
`);
      return execFileSync(vm,["-O"+profile[1],target],{encoding:"utf8",timeout:6000});
    };
    expect(run(result.source)).toBe(run(read("methods.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
