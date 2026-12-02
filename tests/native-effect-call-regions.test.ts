import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {Opcode} from "../src/decode/Opcode.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE, vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("restores an exact void helper while retaining its original call frame and effect order",()=>{
 const fixture=[
  '--!optimize 2',
  'local buffer = {}',
  'local function flush(label)',
  '    emit(label, table.concat(buffer, ","))',
  '    table.clear(buffer)',
  'end',
  'table.insert(buffer, "a")',
  'flush("first")',
  'table.insert(buffer, "b")',
  'table.insert(buffer, "c")',
  'flush("second")',
  'for ordinal = 1, 2 do',
  '    table.insert(buffer, ordinal)',
  '    flush(ordinal)',
  'end',
  'table.insert(buffer, "remaining")',
  'table.clear(buffer)',
  'emit("near", table.concat(buffer, "_"))',
  '',
 ].join("\n");
 const dir=mkdtempSync(join(tmpdir(),"luvex-native-effect-region-")),file=join(dir,"run.luau");
 try{
  for(const debug of [1,2]){
   const flags=["-O2","-g"+debug,"--fflags=false"];
   const compile=(s:string)=>{
    writeFileSync(file,s);return execFileSync(compiler!,["--binary",...flags,file]);
   };
   const run=(s:string)=>{
    // The effect is installed by a separate caller, not part of the
    // bytecode region. It checks whether an extra Lua activation appears.
    writeFileSync(file,'local target = assert(loadstring('+JSON.stringify(s)+', "subject"))\n'+
      'setfenv(target, setmetatable({emit = function(tag, text) print(tag, text, debug.info(2, "n")) end}, {__index=getfenv()}))\n'+
      'target()\n');
    return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
   };
   const original=compile(fixture),out=decompile(original,parseQueryOptions(new URLSearchParams()));
   if(!out.ok)throw Error(out.error);
   expect(out.validation).toEqual([]);
   expect(out.source).toContain('flush("first")');
   expect(out.source).toContain('flush("second")');
   expect(out.source).toMatch(/flush\(\w+\)/);
   expect(out.source).not.toContain('flush("near")');
   expect(out.source.startsWith("--!optimize 2")).toBe(true);
   expect(run(out.source)).toBe(run(fixture));
   const mainCalls=(b:Uint8Array)=>{
    const {module}=decodeBytecode(b,{opcodeEncoding:"official"});
    return module.prototypes[module.mainProtoId]!.instructions.filter(op=>op.opcode===Opcode.CALL).map(op=>[op.b,op.c]);
   };
   expect(mainCalls(compile(out.source))).toEqual(mainCalls(original));
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
