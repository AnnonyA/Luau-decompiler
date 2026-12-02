import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
const source=`local outer = 0
local selected
if true then
    local n = seed()
    local function add(value)
        n += value
        return n, nil
    end
    selected = add
    for i = 1, 3 do
        report(i, add(i))
    end
else
    local held = 0
    local function dormant()
        held += 2
        return "witness-dormant", held, nil
    end
    for i = 1, 2 do
        report(i, dormant())
    end
end
report("live", selected(4))
return outer, nil
`;
it.skipIf(!compiler||!vm)("preserves a physically present dormant alternate, not erased source or an external REF",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-literal-alternate-")),file=join(dir,"run.luau");
  try{for(const opt of [0,1,2])for(const debug of [1,2]){
    const flags=["-O"+opt,"-g"+debug,"--fflags=false"];
    const run=(s:string)=>{
      writeFileSync(file,[
        'local target=assert(loadstring('+JSON.stringify(s)+', "subject"))',
        'setfenv(target,setmetatable({seed=function()return 3 end,report=function(...) print(select("#",...), ...) end},{__index=getfenv()}))',
        'local results=table.pack(target()); print(results.n,results[1],results[2])',
      ].join("\n"));
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    function decode(s:string){
      writeFileSync(file,s);
      const original=execFileSync(compiler!,["--binary",...flags,file],{timeout:5000});
      const r=decompile(original,parseQueryOptions(new URLSearchParams()));
      if(!r.ok)throw Error(r.error);
      expect(r.validation).toEqual([]);
      expect(run(r.source)).toBe(run(s));
      return r.source;
    }
    const result=decode(source);
    if(opt===0)expect(result).toContain('"witness-dormant"');
    if(opt===2)expect(result).not.toContain('"witness-dormant"');
    const single=`local outside = seed()
if false then
    local localOnly = 0
    local function skipped()
        localOnly += 1
        return "witness-single", localOnly, nil
    end
    report(skipped())
end
report("continued", outside, nil)
return outside, nil
`;
    const singleBody=decode(single);
    if(opt===0)expect(singleBody).toContain('"witness-single"');
    if(opt===2)expect(singleBody).not.toContain('"witness-single"');
    const computed=source.replace("if true then","if 2 + 3 == 5 then");
    const computedSource=decode(computed);
    if(opt===0&&debug===2)expect(computedSource).toContain('"witness-dormant"');
    const readOnly=`local outer = seed()
if true then
    report("active-before", outer, nil)
else
    local function recover()
        return function() return "nested-read-witness", outer, nil end
    end
    report(recover()())
end
outer += 2
report("active-after", outer, nil)
return outer, nil
`;
    const externalRead=decode(readOnly);
    if(opt===0)expect(externalRead).toContain('"nested-read-witness"');
    else if(opt===2)expect(externalRead).not.toContain('"nested-read-witness"');
    const nestedWrite=readOnly.replace('return function() return "nested-read-witness"', 
      'return function() outer += 1; return "nested-read-witness"');
    expect(decode(nestedWrite)).not.toContain('"nested-read-witness"');
    const negative=source.replace("held += 2","outer += 2").replace('"witness-dormant", held','"witness-dormant", outer');
    expect(decode(negative)).not.toContain('"witness-dormant"');
  }}finally{rmSync(dir,{recursive:true,force:true});}
});
