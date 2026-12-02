import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;

it.skipIf(!compiler||!vm)("coalesces only native live pressure spans, preserving dynamic arithmetic order and weak roots",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-pressure-packets-")),file=join(dir,"run.luau");
  const fixture=(split:boolean)=>[
    "local seed = makeSeed()",
    ...(split?["do local isolated = seed + 1 end"]:[]),
    ...Array.from({length:146},(_,i)=>"local v"+i+" = seed + "+(i+(split?2:1))),
    'return observe(1), nil, "end", nil',
  ].join("\n");
  try{for(const opt of [0,1,2])for(const debug of [1,2]){
    const flags=["-O"+opt,"-g"+debug,"--fflags=false"];
    const compile=(s:string)=>{
      writeFileSync(file,s);
      const raw=execFileSync(compiler!,["--binary",...flags,file],{timeout:5000});
      const result=decompile(raw,parseQueryOptions(new URLSearchParams()));
      if(!result.ok)throw Error(result.error);
      expect(result.validation).toEqual([]);
      expect(JSON.stringify(result.ast)).not.toContain("registerPressure");
      return result.source;
    };
    const run=(s:string)=>{
      writeFileSync(file,[
        'local target = assert(loadstring('+JSON.stringify(s)+', "arithmetic"))',
        'local weak = setmetatable({}, {__mode="v"})',
        'local total = 0',
        'local seed = setmetatable({}, {__add=function(_, index)',
        '    total += index',
        '    if index == 1 then weak.value = {}; return weak.value end',
        '    if index == 3 then collectgarbage("collect"); print("rooted", weak.value ~= nil) end',
        '    return index',
        'end})',
        'setfenv(target,setmetatable({makeSeed=function() return seed end,observe=function(k) print(total,k); return total end},{__index=getfenv()}))',
        'local r=table.pack(target()); print(r.n, r[1], r[2], r[3], r[4])',
      ].join("\n"));
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    const straight=fixture(false),actual=compile(straight);
    const origin=run(straight);
    expect(run(actual)).toBe(origin);
    expect(actual.match(/^\s*do$/gm)?.length??0).toBe(0);
    const split=fixture(true),control=compile(split);
    expect(run(control)).toBe(run(split));
  }}finally{rmSync(dir,{recursive:true,force:true});}
});
