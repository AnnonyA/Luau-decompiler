import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("spells the implicit positive-zero vector extension without changing native numeric components",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-vector-default-")),file=join(dir,"run.luau");
  try{
    const source='local v=vector.create(2, -0, 6, 0)\nprint(typeof(v), v.x, 1/v.y, v.z, v)\n';
    const flags=["-O2","-g2","--fflags=false"];
    const compile=(s:string)=>{
      writeFileSync(file,s);return execFileSync(compiler!,["--binary",...flags,file]);
    };
    const run=(s:string)=>{
      writeFileSync(file,s);return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    const vectors=(bytes:Uint8Array)=>decodeBytecode(bytes,{opcodeEncoding:"official"}).module.prototypes
      .flatMap(p=>p.constants.filter(c=>c.kind==="vector"));
    const bytes=compile(source),result=decompile(bytes,parseQueryOptions(new URLSearchParams()));
    if(!result.ok)throw Error(result.error);
    expect(result.validation).toEqual([]);
    expect(result.source).toContain("vector.create(2, -0, 6)");
    expect(vectors(compile(result.source))).toEqual(vectors(bytes));
    expect(run(result.source)).toBe(run(source));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
