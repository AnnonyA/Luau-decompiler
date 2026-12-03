import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const fixture=(file:string)=>readFileSync(new URL(`./fixtures/private-template-tails/${file}`,import.meta.url));
it.each(["initializer-O0g2","initializer-O2g2","exposed-O0g2","exposed-O2g2"])(
  "retains field publication and metatable ordering for %s",stem=>{
    const exposed=stem.startsWith("exposed"),optimized=stem.includes("O2");
    const raw=fixture(stem+".luauc");
    const hash=fixture("sha256.txt").toString().split("\n").find(row=>row.endsWith(stem+".luauc"))?.split(" ")[0];
    expect(createHash("sha256").update(raw).digest("hex")).toBe(hash);
    const result=decompile(raw,{opcodeEncoding:"official"});
    if(!result.ok)throw Error(result.error);
    expect(result.validation).toEqual([]);
    if(exposed)expect(result.source).toMatch(/observe\(record\)[\s\S]*record\.alive = value ~= nil/);
    else if(optimized)expect(result.source).toContain('{ ClassName = "Example", payload = value, alive = value ~= nil }');
    const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
    const dir=mkdtempSync(join(tmpdir(),"luvex-template-tail-"));
    try{
      writeFileSync(join(dir,"input.luau"),fixture(exposed?"exposed.luau":"initializer.luau"));
      writeFileSync(join(dir,"rebuilt.luau"),result.source);
      writeFileSync(join(dir,"trace.luau"),`
local function run(init)
  local payloadMarker, meta = {}, {}
  local function verify(value)
    local seen, remembered = {}, nil
    local function observe(record)
      remembered = record
      seen[#seen+1] = "observed:" .. tostring(record.alive)
      setmetatable(record, {__newindex = function(t, k, v)
        seen[#seen+1] = k .. ":" .. tostring(v)
        rawset(t,k,v)
      end})
    end
    local result = table.pack(init(value,meta,observe))
    local r = result[1]
    local keys = {}
    for k in next, r do keys[#keys+1] = k end
    print(result.n, result[2], result[4], result[3] == value, getmetatable(r) == meta,
          r.payload == value, r.alive, r.ClassName, remembered == r,
          table.concat(seen, ","), table.concat(keys, ","))
  end
  verify(payloadMarker)
  verify(nil)
end
run(require("./input"))
run(require("./rebuilt"))`);
      const lines=execFileSync(vm,[optimized?"-O2":"-O0","trace.luau"],{cwd:dir,encoding:"utf8",timeout:5000}).trim().split("\n");
      expect(lines).toHaveLength(4);
      expect(lines[0]).toContain(`4\tnil\tnil\ttrue\ttrue\ttrue\ttrue\tExample\t${exposed}\t`);
      if(exposed)expect(lines[0]).toContain("observed:nil,alive:true");
      expect(lines.slice(2)).toEqual(lines.slice(0,2));
    }finally{rmSync(dir,{recursive:true,force:true});}
  });
