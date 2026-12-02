import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("keeps fixed-arity, physically present lazy calls in their original value arms",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-guarded-native-call-")),file=join(dir,"run.luau");
  try{
    const source=`local a = false and probe("skipped")
local b = true or probe("never")
local c = true and probe("run")
local d = if false then probe("no") else probe("yes")
local witness = 4
send(a, b, c, d, witness)
return a, b, c, d, nil
`;
    const dynamic="local aGate = gate()\n"+source.replace("false and","aGate and").replace("true or","aGate or")
      .replace("true and","aGate and").replace("if false then","if aGate then");
    const run=(s:string,flag:boolean,flags:string[])=>{
      writeFileSync(file,`local target=assert(loadstring(${JSON.stringify(s)},"subject"))
local env={}
env.gate=function() print("gate");return ${flag} end
env.probe=function(name)
  print("probe",name,debug.info(2,"f")==target)
  if name=="run" then return nil,7,nil end
  return name,nil,7,nil
end
env.send=function(...) print("send",select("#",...),...) end
setfenv(target,setmetatable(env,{__index=getfenv()}))
local pack=table.pack(target());print(pack.n,pack[1],pack[2],pack[3],pack[4],pack[5])
`);
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    for(const opt of [0,1,2])for(const debug of [1,2]){
      const flags=["-O"+opt,"-g"+debug,"--fflags=false"];
      function render(s:string){
        writeFileSync(file,s);
        const bytes=execFileSync(compiler!,["--binary",...flags,file],{timeout:5000});
        const result=decompile(bytes,parseQueryOptions(new URLSearchParams()));
        if(!result.ok)throw Error(result.error);
        expect(result.validation).toEqual([]);
        return result.source;
      }
      const actual=render(source);
      if(opt===0){
        expect(actual).toContain('false and probe("skipped")');
        expect(actual).toContain('true or probe("never")');
        expect(actual).toContain('true and probe("run")');
        expect(actual).toContain('if false then probe("no") else probe("yes")');
      }else{
        expect(actual).not.toContain('"skipped"');
        expect(actual).not.toContain('"never"');
      }
      expect(run(actual,false,flags)).toBe(run(source,false,flags));
      const adjusted=render(dynamic);
      for(const flag of [false,true])expect(run(adjusted,flag,flags)).toBe(run(dynamic,flag,flags));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
