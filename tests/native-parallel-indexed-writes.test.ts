import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
const source=`local values = {11, 22, 33}
local slot = 2
slot, values[slot] = slot * 2, "written"
print(slot, values[2], values[4])
return values, slot
`;
const different=`local values = {11, 22, 33}
local slot = 2
local old = slot
local product = slot * 2
values[slot] = "written"
local slot = product
print(slot, old, values[2], values[4])
return values, slot
`;
it.skipIf(!compiler||!vm)("restores only an existing native local updated beside its pre-state index",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-indexed-parallel-")),path=join(dir,"run.luau");
  try{for(const o of [0,1,2])for(const g of [1,2]){
    const flags=["-O"+o,"-g"+g,"--fflags=false"];
    const run=(code:string)=>{
      writeFileSync(path,code);
      return execFileSync(vm!,[...flags,path],{encoding:"utf8",timeout:5000});
    };
    function replay(code:string){
      writeFileSync(path,code);
      const out=decompile(execFileSync(compiler!,["--binary",...flags,path]),parseQueryOptions(new URLSearchParams()));
      if(!out.ok)throw Error(out.error);
      expect(out.validation).toEqual([]);
      const observed=run(code);
      expect(run(out.source)).toBe(observed);
      return {code:out.source,observed};
    }
    const p=replay(source),n=replay(different);
    expect(p.observed).toBe("4\twritten\tnil\n");
    expect(n.observed).toBe("4\t2\twritten\tnil\n");
    if(o===0&&g===2){
      expect(p.code).toMatch(/local \w+ = \{ 11, 22, 33 \}/);
      expect(p.code).toMatch(/slot, \w+\[slot\] = slot \* 2, "written"/);
      expect(n.code).not.toMatch(/slot, \w+\[slot\] =/);
    }
  }}finally{rmSync(dir,{recursive:true,force:true});}
});
