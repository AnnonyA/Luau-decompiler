import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("restores a call-owned record without moving its sibling or changing named captured callbacks",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-record-call-")),file=join(dir,"run.luau");
  try{
    const source=`local store = {}
local proxy = build({}, {
  __index = function(_,key) return trace("get",key,store[key]) end,
  __newindex = function(_,key,value)
    store[key] = value
    trace("set",key,value)
  end,
})
proxy.ok = 7
return proxy.ok, proxy.missing, proxy, nil
`;
    const negative=source.replace("build({},","build(side(),");
    function run(s:string,flags:string[]){
      writeFileSync(file,`local target=assert(loadstring(${JSON.stringify(s)},"subject"))
local env={}
local last
env.build=function(first,mt)
  print("build",next(first)==nil,debug.info(mt.__index,"n"),debug.info(mt.__newindex,"n"))
  last=first
  return setmetatable(first,mt)
end
env.side=function() print("side");return {} end
env.trace=function(kind,k,v) print(kind,k,v,debug.info(2,"n"));return v end
setfenv(target,setmetatable(env,{__index=getfenv()}))
local p=table.pack(target())
print(p.n,p[1],p[2],p[3]==last,p[4])
`);
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    }
    for(const opt of [0,1,2])for(const debug of [1,2]){
      const flags=["-O"+opt,"-g"+debug,"--fflags=false"];
      for(const [input,inline] of [[source,true],[negative,false]] as const){
        writeFileSync(file,input);
        const bytes=execFileSync(compiler!,["--binary",...flags,file],{timeout:5000});
        const result=decompile(bytes,parseQueryOptions(new URLSearchParams()));
        if(!result.ok)throw Error(result.error);
        expect(result.validation).toEqual([]);
        if(inline&&opt===0) {
          expect(result.source).toMatch(/build\(\{\}, \{[\s\S]*__index = function\(/);
          expect(result.source).toContain("__newindex = function(");
        }
        if(!inline)expect(result.source).toContain("side()");
        expect(run(result.source,flags)).toBe(run(input,flags));
      }
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
