import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const fixture=(file:string)=>readFileSync(new URL(`./fixtures/native-parameter-default/${file}`,import.meta.url));
it.each(["replace-O0g1","replace-O2g1","replace-O0g2","replace-O2g2","shadow-O0g1","shadow-O2g1","shadow-O0g2","shadow-O2g2"])(
  "resolves an incoming slot, not a genuine same-name shadow, for %s",stem=>{
    const shadow=stem.startsWith("shadow"),raw=fixture(stem+".luauc");
    const hash=fixture("sha256.txt").toString().split("\n").find(row=>row.endsWith(stem+".luauc"))?.split(" ")[0];
    expect(createHash("sha256").update(raw).digest("hex")).toBe(hash);
    const result=decompile(raw,{opcodeEncoding:"official"});
    if(!result.ok)throw Error(result.error);
    expect(result.validation).toEqual([]);
    if(shadow)expect(result.source).toMatch(/local \w+ = \w+ or \{\}/);
    else expect(result.source).toMatch(/\n    (\w+) = \1 or \{\}\n/);
    const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
    const dir=mkdtempSync(join(tmpdir(),"luvex-native-parameter-"));
    try{
      writeFileSync(join(dir,"input.luau"),fixture(shadow?"shadow.luau":"replace.luau"));
      writeFileSync(join(dir,"rebuilt.luau"),result.source);
      writeFileSync(join(dir,"trace.luau"),`
local function run(f)
  local marker = {}
  for _, input in {marker, false} do
    local pack = table.pack(f(input))
    if type(pack[3]) == "function" then
      print(pack.n, pack[2], pack[1] == input, pack[3]() == input, pack[4]() == pack[1])
    else
      print(pack.n, pack[2], pack[1] == input, pack[3] == pack[1], pack[4])
    end
  end
  local a,b,c,d = f(nil)
  print(type(a),b,if type(c)=="function" then c()==nil else c==a,
      if type(d)=="function" then d()==a else d==nil)
end
run(require("./input"))
run(require("./rebuilt"))`);
      const lines=execFileSync(vm,[stem.includes("O2")?"-O2":"-O0","trace.luau"],{cwd:dir,encoding:"utf8",timeout:5000}).trim().split("\n");
      expect(lines).toHaveLength(6);
      expect(lines[1]).toBe(shadow?"4\tnil\tfalse\ttrue\ttrue":"4\tnil\tfalse\ttrue\tnil");
      expect(lines[2]).toBe("table\tnil\ttrue\ttrue");
      expect(lines.slice(3)).toEqual(lines.slice(0,3));
    }finally{rmSync(dir,{recursive:true,force:true});}
  });
