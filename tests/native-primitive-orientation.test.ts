import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {Opcode} from "../src/decode/Opcode.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("recovers exact reversed numeric compares and refuses changed boundary tests",()=>{
 const fixture=[
  'local function limit(x, lo, hi)',
  '    if x < lo then return lo',
  '    elseif x > hi then return hi end',
  '    return x',
  'end',
  'for i = -2, 13, 5 do',
  '    print("original", i, limit(i, 0, 10))',
  '    print("near", if i <= 0 then 1 elseif i >= 10 then 9 else i)',
  'end',
  '',
 ].join("\n");
 const dir=mkdtempSync(join(tmpdir(),"luvex-native-primitive-orientation-")),file=join(dir,"run.luau");
 try{
  for(const debug of [1,2]){
   const flags=["-O2","-g"+debug,"--fflags=false"];
   const compile=(s:string)=>{
    writeFileSync(file,s);return execFileSync(compiler!,["--binary",...flags,file]);
   };
   const invoke=(s:string)=>{
    writeFileSync(file,s);return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
   };
   const bytes=compile(fixture),out=decompile(bytes,parseQueryOptions(new URLSearchParams()));
   if(!out.ok)throw Error(out.error);
   expect(out.validation).toEqual([]);
   expect(out.source).toMatch(/limit\(\w+, 0, 10\)/);
   expect(out.source.match(/\blimit\(/g)).toHaveLength(2);
   expect(invoke(out.source)).toBe(invoke(fixture));
   const callCount=(b:Uint8Array)=>{
    const {module}=decodeBytecode(b,{opcodeEncoding:"official"});
    return module.prototypes[module.mainProtoId]!.instructions.filter(s=>s.opcode===Opcode.CALL).length;
   };
   expect(callCount(compile(out.source))).toBe(callCount(bytes));
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
