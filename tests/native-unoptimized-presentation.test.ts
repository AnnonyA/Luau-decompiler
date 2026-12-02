import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {Opcode,isFastCall} from "../src/decode/Opcode.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("replays a physically proved unoptimized compiler mode rather than removing call boundaries",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-unoptimized-")),file=join(dir,"run.luau");
  try{
    const source=`local function step(n)
    observe(n, math.abs(n))
    return n + 7
end
return step(-3), nil
`;
    function compile(s:string,o:number,g:number){
      writeFileSync(file,s);
      return execFileSync(compiler!,["--binary","-O"+o,"-g"+g,"--fflags=false",file],{timeout:5000});
    }
    function decode(s:Uint8Array){
      const r=decompile(s,parseQueryOptions(new URLSearchParams()));
      if(!r.ok)throw Error(r.error);
      expect(r.validation).toEqual([]);
      return r.source;
    }
    const run=(s:string)=>{
      writeFileSync(file,`local subject=assert(loadstring(${JSON.stringify(s)},"subject"))
local function observe(n,z)
    print(n,z,debug.info(2,"f")~=subject)
end
setfenv(subject,setmetatable({observe=observe},{__index=getfenv()}))
local p=table.pack(subject())
print(p.n,p[1],p[2])
`);
      return execFileSync(vm!,["-O2","-g2","--fflags=false",file],{encoding:"utf8",timeout:5000});
    };
    for(const g of [1,2]){
      const original=compile(source,0,g),rendered=decode(original);
      expect(rendered).toMatch(/^--!optimize 0/m);
      expect(rendered).not.toMatch(/\(true and \w+\)/);
      expect(rendered).toContain("math.abs(");
      const {module}=decodeBytecode(compile(rendered,2,g),{opcodeEncoding:"official"});
      const ops=module.prototypes.flatMap(p=>p.instructions);
      expect(ops.some(i=>[Opcode.GETIMPORT,Opcode.DUPCLOSURE].includes(i.opcode)||isFastCall(i.opcode))).toBe(false);
      expect(run(rendered)).toBe(run("--!optimize 0\n"+source));
      for(const o of [1,2])expect(decode(compile(source,o,g))).not.toMatch(/^--!optimize 0/m);
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
