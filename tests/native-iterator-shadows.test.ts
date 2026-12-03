import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { decompile } from "../src/decompile.js";
import { block, chunk, ident, lit, type Statement } from "../src/ast/Ast.js";
import { restoreDebugShadowNames } from "../src/reconstruct/DebugShadowNames.js";

const read = (name: string) => readFileSync(new URL(`./fixtures/native-iterator-shadows/${name}`, import.meta.url));
it("pins native induction slots for sibling loop scopes", () => {
  for (const line of read("sha256.txt").toString().trim().split("\n")) {
    const [hash, file] = line.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(hash);
  }
});
it.each(["O0g2","O1g2","O2g2"])("restores sibling iterators without losing captured identities in %s", profile => {
  const out = decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if (!out.ok) throw Error("decompilation failed");
  expect(out.validation).toEqual([]);
  expect(out.source.match(/for index\b/g)).toHaveLength(3);
  const vm = process.env.LUVEX_NATIVE_LUAU;
  if (!vm) return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-iterator-shadows-"));
  try {
    const file=join(dir,"test.luau");
    const run=(src:string)=>{
      writeFileSync(file,`
local maker=assert(loadstring(${JSON.stringify(src)}))()
local values={15,25,35}
local pack=maker(values)
values[2]=51
assert(#pack==9)
for i,callback in ipairs(pack) do
    assert(not rawequal(callback,pack[i+1]))
    local r=table.pack(callback())
    assert(r.n==3 and r[3]==nil)
    print(r[1],r[2])
end
`);
      return execFileSync(vm,["-"+profile.slice(0,2),file],{encoding:"utf8",timeout:5000});
    };
    expect(run(out.source)).toEqual(run(read("reuse.luau").toString()));
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
});
it("rejects even a supplied iterator spelling if it changes a binding", () => {
  const loop: Statement={kind:"numeric-for",name:"index2",nativeIteratorName:"index",start:lit(1),stop:lit(2),
    body:block([{kind:"expression-stmt",expression:{kind:"call",callee:ident("observe"),
      args:[ident("index"),ident("index2")],open:false}}])};
  const ast=chunk([{kind:"local",names:["index"],values:[lit(90)]},loop]);
  restoreDebugShadowNames(ast);
  expect(loop.name).toBe("index2");
});
