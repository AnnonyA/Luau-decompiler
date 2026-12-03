import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const fixture=(file:string)=>readFileSync(new URL(`./fixtures/forward-constructor/${file}`,import.meta.url));
it.each(["private-O0g1","private-O2g1","private-O0g2","private-O2g2","captured-O0g1","captured-O2g1","captured-O0g2","captured-O2g2"])(
  "retains blank declaration and the constructor's single evaluation in %s",stem=>{
    const captured=stem.startsWith("captured");
    const raw=fixture(stem+".luauc");
    const hash=fixture("sha256.txt").toString().split("\n").find(row=>row.endsWith(stem+".luauc"))?.split(" ")[0];
    expect(createHash("sha256").update(raw).digest("hex")).toBe(hash);
    const result=decompile(raw,{opcodeEncoding:"official"});
    if(!result.ok)throw Error(result.error);
    expect(result.validation).toEqual([]);
    if(captured)expect(result.source).toMatch(/local (\w+) = nil[\s\S]+return \1/);
    else expect(result.source).toMatch(/local (\w+)\s+\1 = \{ item = \w+\(\w+\) \}/);
    const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
    const dir=mkdtempSync(join(tmpdir(),"luvex-forward-constructor-"));
    try{
      writeFileSync(join(dir,"input.luau"),fixture(captured?"captured.luau":"private.luau"));
      writeFileSync(join(dir,"rebuilt.luau"),result.source);
      writeFileSync(join(dir,"trace.luau"),`
local function run(init)
  local marker, sentinel, probe = {}, {}, nil
  local numCalls = 0
  local r = table.pack(init(marker, function(value, read)
    numCalls += 1
    probe = read
    if read then assert(read() == nil) end
    return value
  end))
  local obj = r[1]
  print(r.n, r[2], r[3] == marker, r[4], r[5] == obj, r[6],
        obj.__index == obj, numCalls,
        if probe then probe() == obj else false)
  local ok, err = pcall(init, marker, function()
    error(sentinel)
  end)
  print(ok, err == sentinel)
end
run(require("./input"))
run(require("./rebuilt"))`);
      const lines=execFileSync(vm,[stem.includes("O2")?"-O2":"-O0","trace.luau"],{cwd:dir,encoding:"utf8",timeout:5000}).trim().split("\n");
      expect(lines).toHaveLength(4);
      expect(lines[0]).toBe(`6\tnil\ttrue\tnil\ttrue\tnil\ttrue\t1\t${captured}`);
      expect(lines[1]).toBe("false\ttrue");
      expect(lines.slice(2)).toEqual(lines.slice(0,2));
    }finally{rmSync(dir,{recursive:true,force:true});}
  });
