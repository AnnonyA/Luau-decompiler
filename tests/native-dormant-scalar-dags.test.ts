import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
const source=`local tag = seed()
if true then
    report("active", tag, nil)
elseif nil == ((if nil then 0 else false) and ((0 / 0) and nil)) then
    report("nested-witness", tag, nil)
else
    report("final-arm", nil, tag)
end
report("after", tag, nil)
return tag, nil
`;
it.skipIf(!compiler||!vm)("keeps a physically present nested decision only from a closed native scalar DAG",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-dormant-scalar-dag-")),file=join(dir,"case.luau");
  try{
    const external=source.replace("if true then","if bound() then")
      .replace("nil then 0 else false","tag then touch() else false");
    for(const optimization of [0,1,2])for(const debug of [1,2]){
      const flags=["-O"+optimization,"-g"+debug,"--fflags=false"];
      function compile(s:string){
        writeFileSync(file,s);
        const b=execFileSync(compiler!,["--binary",...flags,file],{timeout:5000});
        const result=decompile(b,parseQueryOptions(new URLSearchParams()));
        if(!result.ok)throw Error(result.error);
        expect(result.validation).toEqual([]);
        return result.source;
      }
      function run(s:string,seed:string,gate:boolean){
        const host=[
          'local subject=assert(loadstring('+JSON.stringify(s)+', "subject"))',
          'local e={seed=function() print("seed");return '+seed+' end,',
          'bound=function() print("bound");return '+gate+' end,',
          'touch=function() print("touch");return 0 end,',
          'report=function(...) print(select("#",...), ...) end}',
          'setfenv(subject,setmetatable(e,{__index=getfenv()}))',
          'local pack=table.pack(subject());print(pack.n,pack[1],pack[2])',
        ].join("\n");
        writeFileSync(file,host);
        return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
      }
      const rendered=compile(source);
      if(optimization===0)expect(rendered).toContain('"nested-witness"');
      if(optimization===2)expect(rendered).not.toContain('"nested-witness"');
      expect(run(rendered,'"seed-value"',true)).toBe(run(source,'"seed-value"',true));
      const dynamic=compile(external);
      expect(dynamic).toContain("touch()");
      for(const [value,gate] of [['"seed-value"',false],['false',false],['"seed-value"',true]] as const)
        expect(run(dynamic,value,gate)).toBe(run(external,value,gate));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
