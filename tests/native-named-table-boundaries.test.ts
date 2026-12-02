import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {Opcode} from "../src/decode/Opcode.js";
import {decompile,parseQueryOptions} from "../src/decompile.js";
import {namedTemplateLastStore} from "../src/reconstruct/MixedTableBoundary.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("keeps the original named table key layout across later writes",()=>{
 const source=(duplicate:boolean)=>[
  'local function value(...) print("value", ...) return ... end',
  'local function make(x, flag)',
  `    local box = { first = value(x, 2), second = value(x + 1, 7)${duplicate?", first = value(x + 4, 6)":""} }`,
  '    print("checkpoint", x)',
  '    if flag then x += 1 end',
  '    box.first = value(x + 2, 9)',
  '    for k,v in next,box do print(k,v) end',
  '    return box, nil, x, nil',
  'end',
  'local box,a,b,c=make(3, true)',
  'print(box.first, box.second, a, b, c)',
  '',
 ].join("\n");
 const dir=mkdtempSync(join(tmpdir(),"luvex-named-boundary-")),file=join(dir,"run.luau");
 try{
  for(const opt of [1,2])for(const debug of [1,2]){
   const flags=["-O"+opt,"-g"+debug,"--fflags=false"];
   const compile=(s:string)=>{
    writeFileSync(file,s);return execFileSync(compiler!,["--binary",...flags,file]);
   };
   const run=(s:string)=>{
    writeFileSync(file,s);return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
   };
   const boundary=(bc:Uint8Array)=>{
    const m=decodeBytecode(bc,{opcodeEncoding:"official"}).module;
    const p=m.prototypes.find(p=>p.debugName==="make")!;
    const alloc=p.instructions.find(i=>i.opcode===Opcode.DUPTABLE);
    return alloc&&namedTemplateLastStore(p,alloc);
   };
   const input=source(false),bytes=compile(input);
   expect(boundary(bytes)).toBeDefined();
   expect(boundary(compile(source(true)))).toBeUndefined();
   const out=decompile(bytes,parseQueryOptions(new URLSearchParams()));
   if(!out.ok)throw Error(out.error);
   expect(out.validation).toEqual([]);
   expect(out.source.indexOf('second =')).toBeLessThan(out.source.indexOf('"checkpoint"'));
   expect(out.source.indexOf('.first =')).toBeGreaterThan(out.source.indexOf('"checkpoint"'));
   expect(run(out.source)).toBe(run(input));
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
