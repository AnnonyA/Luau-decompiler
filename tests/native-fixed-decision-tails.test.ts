import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("reconstructs a scalar decision across equal fixed tuple exits only",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-fixed-decision-tails-")),file=join(dir,"run.luau");
  const subject=`local measure=math.abs
local function best(probe, a, b)
    if measure(a-probe) < measure(b-probe) then return a else return b end
end
local function pair(a,b,c,d,p,q)
    return best(p,a,a+c), best(q,b,b+d)
end
return pair,best
`;
  try{for(const g of [1,2]){
    const flags=["-O2","-g"+g,"--fflags=false"];
    const run=(text:string)=>{
      writeFileSync(file,`local target=assert(loadstring(${JSON.stringify(text)}, "source"))
local mt={}
local function point(value) return setmetatable({value=value},mt) end
mt.__add=function(a,b) print("add",a.value,b,debug.info(2,"n"));return point(a.value+b) end
mt.__sub=function(a,b) print("sub",a.value,b,debug.info(2,"n"));return a.value-b end
mt.__tostring=function(a)return tostring(a.value)end
setfenv(target,setmetatable({math={abs=function(a) print("abs",a,debug.info(2,"n"));return math.abs(a) end}},
 {__index=getfenv()}))
local pair=target()
print("pair",pair(point(1),point(2),3,4,0,8))
print("arity",select("#",pair(point(1),point(2),3,4,0,8)))`);
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    const decode=(text:string)=>{
      writeFileSync(file,text);
      const out=decompile(execFileSync(compiler!,["--binary",...flags,file]),parseQueryOptions(new URLSearchParams()));
      if(!out.ok)throw Error(out.error);
      expect(out.validation).toEqual([]);
      return out.source;
    };
    const original=run(subject),result=decode(subject);
    expect(run(result)).toBe(original);
    expect(original).toContain("pair\t1\t6");
    expect(original).toContain("arity\t2");
    expect(result.match(/\bbest\(/g)?.length??0).toBe(3);
    const wide=subject.replace('best(q,b,b+d)\n','best(q,b,b+d), nil\n');
    const negative=decode(wide);
    expect(run(negative)).toBe(run(wide));
    expect(run(wide)).toContain("arity\t3");
  }}finally{rmSync(dir,{recursive:true,force:true});}
});
