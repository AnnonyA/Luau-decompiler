import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {Opcode} from "../src/decode/Opcode.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("recovers native callback argument slots and keeps an authored callback local",()=>{
 const fixture=[
  'local seen = 0',
  'local ok, a, b, c = pcall(function(x)',
  '    seen += x',
  '    return nil, seen, nil',
  'end, 5)',
  'local worked, message = xpcall(function() error("boom", 0) end, function(m)',
  '    seen += 1',
  '    return "handled " .. m',
  'end)',
  'local authored = function(x) return x, nil, x end',
  'print("outside", authored(7))',
  'local success, first, second, third = pcall(authored, 9)',
  'print(ok, a, b, c, worked, message, success, first, second, third, seen)',
  '',
 ].join("\n");
 const dir=mkdtempSync(join(tmpdir(),"luvex-inline-callbacks-")),file=join(dir,"run.luau");
 try{
  for(const opt of [0,1,2])for(const debug of [1,2]){
   const flags=["-O"+opt,"-g"+debug,"--fflags=false"];
   const compile=(s:string)=>{
    writeFileSync(file,s);return execFileSync(compiler!,["--binary",...flags,file]);
   };
   const run=(s:string)=>{
    writeFileSync(file,s);return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
   };
   const bytes=compile(fixture),out=decompile(bytes,parseQueryOptions(new URLSearchParams()));
   if(!out.ok)throw Error(out.error);
   expect(out.validation).toEqual([]);
   expect(out.source).toMatch(/pcall\(function\(/);
   expect(out.source).toMatch(/xpcall\(function\([\s\S]*?end, function\(/);
   expect(out.source).toMatch(/pcall\(\w+, 9\)/);
   expect(run(out.source)).toBe(run(fixture));
   const fast=(b:Uint8Array)=>{
    const {module}=decodeBytecode(b,{opcodeEncoding:"official"});
    return module.prototypes[module.mainProtoId]!.instructions.filter(i=>i.opcode===Opcode.FASTPCALL)
      .map(i=>[i.a,i.b]);
   };
   expect(fast(compile(out.source))).toEqual(fast(bytes));
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
