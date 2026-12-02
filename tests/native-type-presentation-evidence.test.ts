import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("keeps native parameter declarations while making caller-derived primitive types opt-in",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-type-presentation-")),f=join(dir,"run.luau");
  try{
    const source=`local function inferred(n)
    print(n, nil)
    return n
end
local function explicit(n: number)
    print(n, nil)
    return n
end
local a = inferred(7)
local b = explicit(8)
print(a,b)
return a, b, nil
`;
    for(const debug of [1,2]){
      const flags=["-O0","-g"+debug,"--fflags=false"];
      writeFileSync(f,source);
      const raw=execFileSync(compiler!,["--binary","-t1",...flags,f],{timeout:5000});
      const result=decompile(raw,parseQueryOptions(new URLSearchParams()));
      const typed=decompile(raw,{...parseQueryOptions(new URLSearchParams()),typeAnnotations:"functions"});
      if(!result.ok||!typed.ok)throw Error("native decompilation failed");
      expect(result.source).toMatch(/local function inferred\(\w+\)\n/);
      expect(result.source).toMatch(/local function explicit\(\w+: number\)\n/);
      expect(typed.source).toMatch(/local function inferred\(\w+: number\): number/);
      expect(typed.source).toMatch(/local function explicit\(\w+: number\): number/);
      function run(s:string){writeFileSync(f,s);return execFileSync(vm!,[...flags,f],{encoding:"utf8",timeout:5000});}
      expect(run(result.source)).toBe(run(source));
      expect(run(typed.source)).toBe(run(source));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
