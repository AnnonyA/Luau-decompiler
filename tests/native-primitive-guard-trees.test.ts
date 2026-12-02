import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("factors only same-binding primitive guards and preserves every truthiness route",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-primitive-guard-tree-")),file=join(dir,"run.luau");
  try{
    const body=`local result = "unset"
if a and not b or c then result = "then" elseif not (c or d) then result = "other" end
observe(result, 7)
return result, nil
`;
    const literal='local a, b, c, d = nil, "", false, false\n'+body;
    const dynamic="local a, b, c, d = ...\n"+body;
    const effectful=dynamic.replace("not b","not probe(b)");
    const run=(s:string,flags:string[])=>{
      writeFileSync(file,`local target=assert(loadstring(${JSON.stringify(s)},"subject"))
local env={}
env.probe=function(value) print("probe", value);return value end
env.observe=function(...) print("observed",select("#",...),...) end
setfenv(target,setmetatable(env,{__index=getfenv()}))
local truthy={0,"",true,"state"}
for m=0,15 do
  local v={}
  for i=1,4 do
    if bit32.band(m,bit32.lshift(1,i-1))~=0 then v[i]=truthy[i] elseif i%2==0 then v[i]=false end
  end
  local pack=table.pack(target(table.unpack(v,1,4)))
  print(pack.n,pack[1],pack[2])
end
`);
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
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
      for(const [input,kind] of [[literal,"literal"],[dynamic,"dynamic"],[effectful,"effectful"]] as const){
        const source=render(input);
        if(opt===0&&debug===2&&kind==="literal"){
          expect(source).toContain("if a and not b or c then");
          expect(source.match(/ = "then"/g)).toHaveLength(1);
          expect(source.match(/ = "other"/g)).toHaveLength(1);
        }
        if(kind==="effectful")expect(source).toContain("probe(");
        expect(run(source,flags)).toBe(run(input,flags));
      }
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
