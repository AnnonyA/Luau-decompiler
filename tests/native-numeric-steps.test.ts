import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {Opcode} from "../src/decode/Opcode.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("recovers a copied numeric transition, not an unrelated or effectful mutation",()=>{
 const fixture=[
  'local state = 0',
  'local function step()',
  '    state += 1',
  '    return state',
  'end',
  'print(state, step(), state + 0, step())',
  'local prior = state',
  'step()',
  'print(prior, state)',
  'state += 1',
  'print(state)',
  'local mt = { __add = function(_, v) print("add", v) return { tag = v } end }',
  'local stored = setmetatable({}, mt)',
  'local function advance()',
  '    stored += 2',
  '    return stored',
  'end',
  'local x = advance()',
  'print(x.tag)',
  '',
 ].join("\n");
 const dir=mkdtempSync(join(tmpdir(),"luvex-native-numeric-steps-")),file=join(dir,"run.luau");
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
   expect(out.source.match(/\bstep\(\)/g)?.length).toBeGreaterThanOrEqual(3);
   expect(out.source.match(/\badvance\(\)/g)).toHaveLength(1);
   expect(out.source.match(/\+= 1/g)).toHaveLength(2);
   expect(invoke(out.source)).toBe(invoke(fixture));
   const calls=(b:Uint8Array)=>{
    const {module}=decodeBytecode(b,{opcodeEncoding:"official"});
    return module.prototypes[module.mainProtoId]!.instructions.filter(x=>x.opcode===Opcode.CALL).length;
   };
   expect(calls(compile(out.source))).toBe(calls(bytes));
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
