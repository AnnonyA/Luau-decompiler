import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;

it.skipIf(!compiler||!vm)("restores truthy scalar native return ladders but never folds a selected false into fallthrough",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-return-ladder-")),file=join(dir,"run.luau");
  try{for(const debug of [1,2]){
    const flags=["-O2","-g"+debug,"--fflags=false"];
    const fixture=`--!optimize 2
local function classify(n)
    return n < 0 and "negative" or n == 0 and "" or n < 3 and 0 or n < 6 and true or nil
end
for _, n in {-1, 0, 2, 4, 7, 0/0} do
    print(n, classify(n))
end
`;
    const control=fixture.replace('return n < 0 and "negative" or n == 0 and "" or n < 3 and 0 or n < 6 and true or nil',
      'if n < 0 then return false end; if n == 0 then return "" end; if n < 3 then return 0 end; if n < 6 then return true end; return nil');
    const run=(s:string)=>{
      writeFileSync(file,s);
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    for(const [src,allowed] of [[fixture,true],[control,false]] as const){
      writeFileSync(file,src);
      const bytes=execFileSync(compiler!,["--binary",...flags,file],{timeout:5000});
      const r=decompile(bytes,parseQueryOptions(new URLSearchParams()));
      if(!r.ok)throw Error(r.error);
      const body=r.source.match(/(?:local )?function classify\([^\n]+\n[\s\S]*?\nend/)?.[0];
      expect(body).toBeDefined();
      expect(/return[^\n]+ and [^\n]+ or /.test(body!)).toBe(allowed);
      expect(run(r.source)).toBe(run(src));
    }
  }}finally{rmSync(dir,{recursive:true,force:true});}
});
