import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
import {chunk,ident,lit,type Statement} from "../src/ast/Ast.js";
import {recoverPrivateParallelSwaps} from "../src/reconstruct/PrivateParallelSwaps.js";

const fixture=(file:string)=>readFileSync(new URL(`./fixtures/private-parallel-swaps/${file}`,import.meta.url));

it.each(["swap-O0g2","swap-O2g2","authored-temp-O0g2","authored-temp-O2g2"])(
  "preserves list identities, live observations and nil slots for %s",stem=>{
    const authored=stem.startsWith("authored-temp");
    const bytes=fixture(stem+".luauc");
    const hash=fixture("sha256.txt").toString().split("\n").find(row=>row.endsWith(stem+".luauc"))?.split(" ")[0];
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(hash);
    const rebuilt=decompile(bytes,{opcodeEncoding:"official"});
    if(!rebuilt.ok)throw Error(rebuilt.error);
    expect(rebuilt.validation).toEqual([]);
    if(authored) expect(rebuilt.source).toMatch(/local saved = \w+\n\s+\w+ = \w+\n\s+\w+\(view\)\n\s+\w+ = saved/);
    else expect(rebuilt.source).toMatch(/\b(\w+), (\w+) = \2, \1\b/);
    const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
    const dir=mkdtempSync(join(tmpdir(),"luvex-swap-"));
    try{
      const run=(body:string)=>{
        const path=join(dir,"witness.luau");
        writeFileSync(path,`local function load(...)
${body}
end
local sentinel, prev = {}, nil
local function observation(...)
  local a = table.pack(...)
  if type(a[1]) == "function" then a = table.pack(a[1]()) end
  print(a.n, a[2], a[4], a[1] == a[3], a[1] == prev, a[1][1] == sentinel)
  prev = a[1]
end
local a = table.pack(load(sentinel, observation))
${authored?'print(a.n, a[3], a[2] ~= a[4], a[2] == prev, a[2][1] == sentinel)':
            'print(a.n, a[2], a[4], a[1] ~= a[3], a[1] == prev, a[1][1] == sentinel)'}
`);
        return execFileSync(vm,["-O2",path],{encoding:"utf8",timeout:5000});
      };
      const source=fixture(authored?"authored-temp.luau":"swap.luau").toString();
      const original=run(source);
      expect(original.split("\n")[0]).toBe(`4\tnil\tnil\t${authored}\tfalse\ttrue`);
      expect(run(rebuilt.source)).toBe(original);
    }finally{rmSync(dir,{recursive:true,force:true});}
  });
it("keeps a generated snapshot if the old value survives the exchange",()=>{
  const input:Statement[]=[
    {kind:"local",names:["a","b"],values:[lit(1),lit(2)]},
    {kind:"local",names:["held"],values:[ident("b")],syntheticValueSnapshot:true},
    {kind:"assign",targets:[ident("b")],values:[ident("a")]},
    {kind:"assign",targets:[ident("a")],values:[ident("held")]},
    {kind:"return",values:[ident("held"),ident("a"),ident("b")]},
  ];
  const ast=chunk(input);
  expect(recoverPrivateParallelSwaps(ast)).toBe(ast);
});
