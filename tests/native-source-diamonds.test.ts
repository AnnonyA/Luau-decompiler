import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("preserves explicitly encoded source branches without making the untaken effect run",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-diamonds-"));
  try{
    const a=join(dir,"input.luau"),b=join(dir,"run.luau");
    const host='function mark(x) print(x) end\nfunction choose() return false end\n';
    for(const debug of [1,2])for(const known of ["true","false","choose()"]){
      const source=[
        "local flag="+known,
        "if flag then",
        '  mark("accepted")',
        "else",
        '  mark("rejected")',
        "end",
        'mark("end")',
        '',
      ].join("\n");
      const flags=["-O0","-g"+debug,"--fflags=false"];
      writeFileSync(a,source);
      const result=decompile(execFileSync(compiler!,["--binary",...flags,a]),parseQueryOptions(new URLSearchParams()));
      if(!result.ok)throw Error(result.error);
      expect(result.validation).toEqual([]);
      expect(result.source).toContain('"accepted"');
      expect(result.source).toContain('"rejected"');
      const run=(text:string)=>{
        writeFileSync(b,host+text);
        return execFileSync(vm!,[...flags,b],{encoding:"utf8",timeout:5000});
      };
      expect(run(result.source)).toBe(run(source));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
