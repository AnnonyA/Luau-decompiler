import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
const fixture=`--!optimize 2
local marks = makeMarks()
local function tap(mark, value)
    marks[#marks + 1] = mark
    return value
end
for _, value in values() do
    local x = tap("value", value)
    local y = tap("test", value) and tap("yes", value) or tap("no", value)
    if tap("guard", value) then report("true", x, y, nil) else report("false", x, y, nil) end
end
`;
it.skipIf(!compiler||!vm)("restores native append-and-forward packets without skipping nil, lookup or store effects",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-append-return-")),file=join(dir,"run.luau");
  try{for(const debug of [1,2]){
    const flags=["-O2","-g"+debug,"--fflags=false"];
    const compile=(s:string)=>{writeFileSync(file,s);return execFileSync(compiler!,["--binary",...flags,file],{timeout:5000});};
    const run=(s:string)=>{
      writeFileSync(file,[
        'local target=assert(loadstring('+JSON.stringify(s)+', "subject"))',
        'local position = 0',
        'local meta = {__len=function() print("len", position, debug.info(2,"n")); return position end,',
        ' __newindex=function(_, k, v) print("write",k,v,debug.info(2,"n")); position=k end}',
        'local entries = {true, false, nil, "string"}',
        'setfenv(target,setmetatable({makeMarks=function()return setmetatable({},meta)end,',
        ' values=function() local i=0; return function() i+=1; if i<=4 then return i,entries[i] end end end,',
        ' report=function(...) print(select("#",...), ...) end},{__index=getfenv()})); target()',
      ].join("\n"));
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    const ys=decompile(compile(fixture),parseQueryOptions(new URLSearchParams()));
    if(!ys.ok)throw Error(ys.error);
    expect(ys.validation).toEqual([]);
    expect(ys.source.match(/\btap\(/g)?.length).toBeGreaterThanOrEqual(4);
    expect(run(ys.source)).toBe(run(fixture));
    expect(ys.source).toMatch(/tap\("test", \w+\) and tap\("yes", \w+\) or tap\("no", \w+\)/);
    const inverse=fixture.replace('    if tap("guard", value)',
      '    local z = not (tap("left", value) and not tap("right", value)) or tap("fallback", value)\n'+
      '    report("inverted", z, nil)\n    if tap("guard", value)');
    const restoredInverse=decompile(compile(inverse),parseQueryOptions(new URLSearchParams()));
    if(!restoredInverse.ok)throw Error(restoredInverse.error);
    expect(restoredInverse.source).toMatch(/not \(tap\("left", \w+\) and not tap\("right", \w+\)\) or tap\("fallback", \w+\)/);
    expect(run(restoredInverse.source)).toBe(run(inverse));
    const split=fixture.replace('local y = tap("test", value) and tap("yes", value) or tap("no", value)',[
      'local y',
      'if tap("test", value) then',
      '    y = tap("yes", value)',
      '    if not y then y = tap("false-result", value) end',
      'else y = tap("false-guard", value) end',
    ].join("\n    "));
    const mixed=decompile(compile(split),parseQueryOptions(new URLSearchParams()));
    if(!mixed.ok)throw Error(mixed.error);
    expect(mixed.source).toContain('"false-result"');
    expect(mixed.source).toContain('"false-guard"');
    expect(run(mixed.source)).toBe(run(split));

    const ctrl=fixture.replace("#marks + 1","#marks + 2");
    const no=decompile(compile(ctrl),parseQueryOptions(new URLSearchParams()));
    if(!no.ok)throw Error(no.error);
    expect(no.source.match(/\btap\(/g)).toHaveLength(1);
    expect(run(no.source)).toBe(run(ctrl));
  }}finally{rmSync(dir,{recursive:true,force:true});}
});
