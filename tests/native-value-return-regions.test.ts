import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
const fixture=`--!optimize 2
local records = makeRecords()
local function take()
    local result = table.concat(records, ":")
    table.clear(records)
    return result
end
for i = 1, 3 do
    local snapshot = take()
    report(i, snapshot, nil)
    records[1] = i
end
`;
it.skipIf(!compiler||!vm)("restores the first native scalar across later effects without moving lookups or opening results",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-returned-region-")),file=join(dir,"run.luau");
  try{for(const debug of [1,2]){
    const flags=["-O2","-g"+debug,"--fflags=false"];
    const compile=(s:string)=>{writeFileSync(file,s);return execFileSync(compiler!,["--binary",...flags,file],{timeout:5000});};
    const run=(s:string)=>{
      writeFileSync(file,[
        'local target=assert(loadstring('+JSON.stringify(s)+', "subject"))',
        'local methods = {concat=function(t, sep) print("concat", sep, t[1], debug.info(2,"n")); return t[1], nil, "extra" end,',
        ' clear=function(t) print("clear", t[1], debug.info(2,"n")); t[1]=nil; return "different", nil end}',
        'local library=setmetatable({}, {__index=function(_,k) print("lookup", k, debug.info(2,"n")); return methods[k] end})',
        'setfenv(target,setmetatable({table=library,makeRecords=function()return {"start"} end,',
        ' report=function(...) print(select("#",...), ...) end},{__index=getfenv()})); target()',
      ].join("\n"));
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    const yes=decompile(compile(fixture),parseQueryOptions(new URLSearchParams()));
    if(!yes.ok)throw Error(yes.error);
    expect(yes.validation).toEqual([]);
    expect(yes.source.match(/\btake\(\)/g)).toHaveLength(2);
    expect(run(yes.source)).toBe(run(fixture));
    const negative=fixture.replace("local snapshot = take()",[
      "table.clear(records)",'local snapshot = table.concat(records, ":")',
    ].join("\n    "));
    const no=decompile(compile(negative),parseQueryOptions(new URLSearchParams()));
    if(!no.ok)throw Error(no.error);
    expect(no.source.match(/\btake\(\)/g)).toHaveLength(1);
    expect(run(no.source)).toBe(run(negative));
  }}finally{rmSync(dir,{recursive:true,force:true});}
});
