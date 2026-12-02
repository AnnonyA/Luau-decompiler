import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("keeps physically present scalar short-circuit guards without eager metamethods",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-value-guards-")),file=join(dir,"run.luau");
  try{
    const source=`local x = supplied()
local fallback = false and (x + 1)
local keep = true or -x
send(fallback, keep)
return fallback, keep, nil
`;
    const dynamic="local key = readGate()\n"+source.replace("false and","key and").replace("true or","key or");
    const run=(s:string,flag:boolean,options:string[])=>{
      writeFileSync(file,`local target=assert(loadstring(${JSON.stringify(s)},"subject"))
local value=setmetatable({},{
  __add=function(_,n) print("add",n);return n+2 end,
  __unm=function() print("minus");return -7 end
})
local env={
  supplied=function() print("supplied");return value end,
  readGate=function() print("gate");return ${flag} end,
  send=function(...) print("send",select("#",...),...) end,
}
setfenv(target,setmetatable(env,{__index=getfenv()}))
local pack=table.pack(target());print(pack.n,pack[1],pack[2],pack[3])
`);
      return execFileSync(vm!,[...options,file],{encoding:"utf8",timeout:5000});
    };
    for(const opt of [0,1,2])for(const debug of [1,2]){
      const flags=["-O"+opt,"-g"+debug,"--fflags=false"];
      function render(s:string){
        writeFileSync(file,s);
        const raw=execFileSync(compiler!,["--binary",...flags,file],{timeout:5000});
        const result=decompile(raw,parseQueryOptions(new URLSearchParams()));
        if(!result.ok)throw Error(result.error);
        expect(result.validation).toEqual([]);
        return result.source;
      }
      const recovered=render(source);
      if(opt===0){
        expect(recovered).toMatch(/false and [^\n]+\+ 1/);
        expect(recovered).toMatch(/true or -\w+/);
      }else{
        expect(recovered).not.toContain("false and");
        expect(recovered).not.toContain("true or");
      }
      expect(run(recovered,false,flags)).toBe(run(source,false,flags));
      const dead=`local x = supplied()
local unused = false and -x
local nextValue = true and x + 2
send("next", 3)
return nil, 7, nil
`;
      const deadResult=render(dead);
      if(opt===0&&debug===2) {
        expect(deadResult).toMatch(/local unused = false and -\w+/);
        expect(deadResult).toMatch(/local nextValue = true and [^\n]+\+ 2/);
      }
      expect(run(deadResult,false,flags)).toBe(run(dead,false,flags));
      const variable=render(dynamic);
      for(const flag of [false,true])expect(run(variable,flag,flags)).toBe(run(dynamic,flag,flags));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
