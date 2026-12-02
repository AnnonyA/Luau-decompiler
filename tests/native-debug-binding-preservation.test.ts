import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("retains an explicit unused debug scalar and separates later writes from an empty initializer",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-debug-local-"));
  try{
    const a=join(dir,"input.luau"),b=join(dir,"run.luau");
    const host='function mark(x) print(x); return x,nil,14 end\n';
    const flags=["-O0","-g2","--fflags=false"];
    for(const separate of [true,false]){
      const text=["local spare=4317",
        ...(separate?['local written = {}','written.first = mark("first")','written.second = mark("second")']:
           ['local written = {','  first = mark("first"),','  second = mark("second"),','}']),
        'for k,v in written do print(k,v) end','print(written.first,written.second)',''].join("\n");
      writeFileSync(a,text);
      const result=decompile(execFileSync(compiler!,["--binary",...flags,a]),parseQueryOptions(new URLSearchParams()));
      if(!result.ok)throw Error(result.error);
      expect(result.validation).toEqual([]);
      expect(result.source).toMatch(/local spare(?:: number)? = 4317/);
      expect(/local \w+ = \{\}/.test(result.source),result.source).toBe(separate);
      const run=(source:string)=>{
        writeFileSync(b,host+source);
        return execFileSync(vm!,[...flags,b],{encoding:"utf8",timeout:5000});
      };
      expect(run(result.source)).toBe(run(text));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
