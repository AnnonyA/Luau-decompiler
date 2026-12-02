import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("preserves a physically present named scalar initializer without guessing a stripped declaration",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-dead-debug-scalar-")),file=join(dir,"run.luau");
  try{
    const fixture=`local unusedResult = (3 + 4) * 5
local sentinel = 16
print(sentinel, nil)
`;
    for(const opt of [0,2])for(const debug of [1,2]){
      const flags=["-O"+opt,"-g"+debug,"--fflags=false"];
      const run=(s:string)=>{
        writeFileSync(file,s);
        return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
      };
      writeFileSync(file,fixture);
      const bytes=execFileSync(compiler!,["--binary",...flags,file],{timeout:5000});
      const r=decompile(bytes,parseQueryOptions(new URLSearchParams()));
      if(!r.ok)throw Error(r.error);
      if(opt===0&&debug===2)expect(r.source).toMatch(/local unusedResult = \(3 \+ 4\) \* 5/);
      else if(opt===0)expect(r.source).toMatch(/local [A-Za-z_]\w* = \(3 \+ 4\) \* 5/);
      else expect(r.source).not.toContain("(3 + 4) * 5");
      expect(run(r.source)).toBe(run(fixture));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
