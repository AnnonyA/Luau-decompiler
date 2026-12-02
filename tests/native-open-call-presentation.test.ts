import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {Opcode} from "../src/decode/Opcode.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("prints genuine open literal CALLs directly but keeps scalar calls and frames fenced",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-open-call-")),file=join(dir,"run.luau");
  try{for(const debug of [1,2]){
    const flags=["-O2","-g"+debug,"--fflags=false"];
    const compile=(s:string)=>{writeFileSync(file,s);return execFileSync(compiler!,["--binary",...flags,file],{timeout:5000});};
    const run=(s:string)=>{
      writeFileSync(file,[
        'local target=assert(loadstring('+JSON.stringify(s)+', "subject"))',
        'setfenv(target,setmetatable({reflect=function(key) print("frame", key, debug.info(2, "n")); return key end}, {__index=getfenv()}))',
        'local values=table.pack(target()); print(values.n, values[1], values[2], values[3], values[4])',
      ].join("\n"));
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    const wide=`--!optimize 2
local function produce(value)
    return reflect(value), nil, 7, nil
end
local function invoke(value)
    return produce(value)
end
return invoke("wide")
`;
    const scalar=wide.replace("return produce(value)","return ((true and produce)(value))");
    const narrow=wide.replace("return reflect(value), nil, 7, nil","return reflect(value), nil").replace("return reflect(value), nil","return (reflect(value))")
      .replace("return produce(value)","return (true and produce)(value)");
    function validate(s:string,open:boolean,direct:boolean){
      const orig=compile(s),result=decompile(orig,parseQueryOptions(new URLSearchParams()));
      if(!result.ok)throw Error(result.error);
      expect(result.validation).toEqual([]);
      const body=result.source.match(/(?:local )?function invoke\([^\n]+\n[\s\S]*?\nend/)?.[0];
      expect(body).toBeDefined();
      if(direct)expect(body).toMatch(/return produce\([A-Za-z_][A-Za-z_0-9]*\)/);
      else expect(body).toMatch(/true and produce/);
      expect(run(result.source)).toBe(run(s));
      for(const bytes of [orig,compile(result.source)]){
        const {module}=decodeBytecode(bytes,{opcodeEncoding:"official"});
        const runner=module.prototypes.find(p=>p.debugName==="invoke");
        expect(runner).toBeDefined();
        expect(runner!.instructions.some(op=>op.opcode===Opcode.CALL&&(op.c===0)===open)).toBe(true);
      }
    }
    validate(wide,true,true);
    validate(scalar,false,false);
    validate(narrow,true,false);
  }}finally{rmSync(dir,{recursive:true,force:true});}
});
