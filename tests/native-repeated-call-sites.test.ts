import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { decompile } from "../src/decompile.js";

const read = (name: string) => readFileSync(new URL(`./fixtures/native-repeated-call-sites/${name}`, import.meta.url));
it("pins compiler-unrolled and deliberately distinct source call sites", () => {
  for (const line of read("sha256.txt").toString().trim().split("\n")) {
    const [sha, file] = line.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each([["loop","g1"],["distinct","g1"],["loop","g2"],["distinct","g2"]])("recovers observable call-site equality only when native lines agree: %s/%s",(kind,debug) => {
  const out=decompile(read(kind+"-O2"+debug+".luauc"),{opcodeEncoding:"official",rerollUnrolledLoops:false});
  if(!out.ok)throw Error("decompilation failed");
  expect(out.validation).toEqual([]);
  expect(out.source.includes("for iteration = 1, 2 do")).toBe(kind==="loop");
  if (debug==="g2") expect(out.source.includes("local item =")).toBe(true);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-call-sites-"));
  try {
    const file=join(dir,"test.luau");
    const run=(src:string)=>{
      writeFileSync(file,`
local maker=assert(loadstring(${JSON.stringify(src)}))()
local sites, trace={},{}
local make = function(...)
    local values=table.pack(...)
    assert(values.n==3 and values[1]==nil and values[2]==17 and values[3]==nil)
    table.insert(trace,"make")
    return {value=values[2]},nil,22
end
local consume = function(item)
    assert(item.value==17)
    table.insert(trace,"consume")
    table.insert(sites,debug.info(2,"l"))
end
maker({make=make,consume=consume},function()
    table.insert(trace,"produce")
    return nil,17,nil
end)()
assert(#sites==2)
print(table.concat(trace,","),sites[1]==sites[2])
`);
      return execFileSync(vm,["-O2",file],{encoding:"utf8",timeout:5000});
    };
    expect(run(out.source)).toEqual(run(read(kind+".luau").toString()));
  } finally {rmSync(dir,{recursive:true,force:true});}
});
