import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
const source=`local M = {version=2, title="sample"}
local Methods = {}
local Meta = {__index=Methods}
function Methods:read()
    return self.value
end
M.new = function(v)
    return setmetatable({value=v},Meta)
end
return M
`;
const negative=`local M = {title=observe(), version=2}
local Meta = {__index={read=function(self) return self.value end}}
M.new = function(v)
    return setmetatable({value=v},Meta)
end
return M
`;
it.skipIf(!compiler||!vm)("keeps separate source owners while an older inert export table is pending",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-independent-tables-")),file=join(dir,"run.luau");
  try{for(const o of [0,1,2])for(const g of [1,2]){
    const flags=["-O"+o,"-g"+g,"--fflags=false"];
    const run=(code:string)=>{
      writeFileSync(file,`local f=assert(loadstring(${JSON.stringify(code)},"subject"))
setfenv(f,setmetatable({observe=function() print("earlier effect");return "sample" end},{__index=getfenv()}))
local lib=f()
local a,b=lib.new(12),lib.new(31)
print(lib.version,lib.title,a:read(),b:read(),a.read==b.read,debug.info(a.read,"n"))
getmetatable(a).__index.read=function(self) return self.value+1 end
print(a:read(),b:read())
`);
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    function replay(code:string){
      writeFileSync(file,code);
      const result=decompile(execFileSync(compiler!,["--binary",...flags,file]),parseQueryOptions(new URLSearchParams()));
      if(!result.ok)throw Error(result.error);
      expect(result.validation).toEqual([]);
      const before=run(code);
      expect(run(result.source)).toBe(before);
      expect(before).toContain("2\tsample\t12\t31\ttrue\tread");
      expect(before).toContain("13\t32");
      return result;
    }
    const p=replay(source),n=replay(negative);
    expect(run(negative)).toMatch(/^earlier effect\n/);
    if(o>0){
      expect(p.source).toMatch(/^local \w+ = \{ version = 2, title = "sample" \}/m);
      expect(p.source.indexOf('title = "sample"')).toBeLessThan(p.source.indexOf(":read("));
      const identity=p.source.match(/local (\w+) = \{\}\nlocal \w+ = \{ __index = (\w+) \}/);
      expect(identity).not.toBeNull();
      expect(identity?.[1]).toBe(identity?.[2]);
      expect(p.source).toContain("function "+identity![1]+":read(");
      expect(n.source).not.toMatch(/local \w+ = \{\}\nlocal \w+ = \{ __index = \w+ \}/);
    }
  }}finally{rmSync(dir,{recursive:true,force:true});}
});
