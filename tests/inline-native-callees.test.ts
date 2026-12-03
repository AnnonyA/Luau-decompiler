import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const fixture=(file:string)=>readFileSync(new URL(`./fixtures/inline-native-callees/${file}`,import.meta.url));
it.each(["predicate-O0g1","predicate-O0g2","predicate-O2g2","authored-alias-O0g1","authored-alias-O0g2","authored-alias-O2g2"])(
  "preserves native global lookup and argument evaluation order for %s",stem=>{
    const authored=stem.startsWith("authored"),optimized=stem.includes("O2");
    const bytecode=fixture(stem+".luauc");
    const hash=fixture("sha256.txt").toString().split("\n").find(row=>row.endsWith(stem+".luauc"))?.split(" ")[0];
    expect(createHash("sha256").update(bytecode).digest("hex")).toBe(hash);
    const result=decompile(bytecode,{opcodeEncoding:"official"});
    if(!result.ok)throw Error(result.error);
    expect(result.validation).toEqual([]);
    if(authored&&stem.endsWith("g2"))expect(result.source).toContain("local saved = assert");
    if(!authored&&!optimized)expect(result.source).toMatch(/\(assert\)\(type\(/);
    if(!authored&&optimized)expect(result.source).toMatch(/local result = type\(.+\n\s+assert\(result,/);
    const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
    const dir=mkdtempSync(join(tmpdir(),"luvex-native-callee-"));
    try{
      writeFileSync(join(dir,"input.luau"),fixture(authored?"authored-alias.luau":"predicate.luau"));
      writeFileSync(join(dir,"rebuilt.luau"),result.source);
      writeFileSync(join(dir,"trace.luau"),`
local function run(f)
  local trace, current, sentinel = {}, "early", {}
  local env = setmetatable({}, {__index = function(_, key)
    trace[#trace+1] = "lookup:" .. key
    if key == "type" then
      return function(input)
        trace[#trace+1] = "type"
        current = "late"
        return type(input)
      end
    elseif key == "assert" then
      local chosen = current
      return function(result, label)
        trace[#trace+1] = chosen .. ":" .. label .. ":" .. tostring(result)
      end
    elseif key == "observe" then
      return function(event) trace[#trace+1] = event end
    end
    error(key)
  end})
  setfenv(f, env)
  local packed = table.pack(f(sentinel))
  print(table.concat(trace, ","))
  print(packed.n, packed[1] == sentinel, packed[2], packed[3], packed[4])
end
run(require("./input"))
run(require("./rebuilt"))`);
      const mode=optimized?"-O2":"-O0";
      const lines=execFileSync(vm,[mode,"trace.luau"],{cwd:dir,encoding:"utf8",timeout:5000}).trim().split("\n");
      expect(lines).toHaveLength(4);
      expect(lines[1]).toBe("4\ttrue\tnil\t7\tnil");
      expect(lines.slice(2)).toEqual(lines.slice(0,2));
      if(authored)expect(lines[0]).toBe("lookup:assert,lookup:observe,before,lookup:type,type,early:condition:true");
      else if(optimized)expect(lines[0]).toContain("lookup:type,type,lookup:assert,late:condition:true");
      else expect(lines[0]).toContain("lookup:assert,lookup:type,type,early:condition:true");
    }finally{rmSync(dir,{recursive:true,force:true});}
  });
