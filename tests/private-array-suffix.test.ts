import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const fixture=(file:string)=>readFileSync(new URL(`./fixtures/private-array-suffix/${file}`,import.meta.url));
it.each(["fixed-O0g2","fixed-O2g2","open-O0g2","open-O2g2","observed-O0g2","observed-O2g2"])(
  "keeps the native list packet's arity, order and exposure in %s",stem=>{
    const style=stem.split("-")[0]!,raw=fixture(stem+".luauc");
    const hash=fixture("sha256.txt").toString().split("\n").find(row=>row.endsWith(stem+".luauc"))?.split(" ")[0];
    expect(createHash("sha256").update(raw).digest("hex")).toBe(hash);
    const result=decompile(raw,{opcodeEncoding:"official"});
    if(!result.ok)throw Error(result.error);
    expect(result.validation).toEqual([]);
    if(style==="observed")expect(result.source).toMatch(/observe\)?\(list\)[\s\S]+list\[1\]/);
    else if(stem==="fixed-O2g2")expect(result.source).toMatch(/\{ value\.trace or value\.error, \(produce\(value\.context\)\) \}/);
    const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
    const dir=mkdtempSync(join(tmpdir(),"luvex-private-array-suffix-"));
    try{
      writeFileSync(join(dir,"input.luau"),fixture(style+".luau"));
      writeFileSync(join(dir,"rebuilt.luau"),result.source);
      writeFileSync(join(dir,"trace.luau"),`
local function run(f)
  local events, payload, saved, sentinel = {}, {}, nil, {}
  local function mark(label) events[#events+1] = label end
  local codec = setmetatable({}, {__index=function(_,key)
    mark("lookup-"..key)
    if key == "observe" then
      return function(t)
        saved=t
        assert(next(t)==nil)
        mark("blank")
      end
    end
    return function(t)
      assert(saved==nil or saved==t)
      mark("finish")
      return t,nil,t[3],nil
    end
  end})
  local v = setmetatable({}, {__index=function(_,key)
    mark("read-"..key)
    return key=="error" and payload or nil
  end})
  local p = table.pack(f(codec,v,function()
    mark("produce")
    return nil,payload,nil
  end))
  print(p.n,p[2],p[4],p[1][1]==payload,p[1][2],p[3]==payload,table.concat(events,","))
  local ok, err = pcall(f,codec,v,function() error(sentinel) end)
  print(ok,err==sentinel)
end
run(require("./input"))
run(require("./rebuilt"))`);
      const lines=execFileSync(vm,[stem.includes("O2")?"-O2":"-O0","trace.luau"],{cwd:dir,encoding:"utf8",timeout:5000}).trim().split("\n");
      expect(lines).toHaveLength(4);
      expect(lines[0]).toContain(`4\tnil\tnil\ttrue\tnil\t${style==="open"}\t`);
      expect(lines[1]).toBe("false\ttrue");
      expect(lines.slice(2)).toEqual(lines.slice(0,2));
    }finally{rmSync(dir,{recursive:true,force:true});}
  });
