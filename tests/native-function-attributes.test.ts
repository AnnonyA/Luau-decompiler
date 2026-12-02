import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {nativeFunctionAttribute,type BytecodeModule,type Prototype} from "../src/decode/Prototype.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it("distinguishes the native function bit from root aggregation and other flags",()=>{
 const isNative=(version:number,id:number,flags:number)=>nativeFunctionAttribute(
   {version,mainProtoId:2} as BytecodeModule,{id,flags} as Prototype);
 expect(isNative(6,0,12)).toBe(true);
 expect(isNative(6,1,11)).toBeUndefined();
 expect(isNative(6,2,4)).toBeUndefined();
 expect(isNative(3,0,4)).toBeUndefined();
});

it.skipIf(!compiler||!vm)("round-trips native child flags through declarations, methods and expressions",()=>{
 const fixture=[
  'local offset = ... or 2',
  '@native',
  'local function marked(x)',
  '    return x + offset',
  'end',
  'local ordinary = function(x) return x - offset end',
  'local callbacks = { anon = @native function(x) return x * offset end }',
  'local module = {base = 10}',
  '@native',
  'function module:method(x)',
  '    return self.base + x',
  'end',
  'local function apply(cb, x) return cb(x) end',
  'print(marked(4), ordinary(4), callbacks.anon(4), module:method(4), apply(@native function(x) return x^2 end, 4))',
  '',
 ].join("\n");
 const dir=mkdtempSync(join(tmpdir(),"luvex-native-attributes-")),file=join(dir,"run.luau");
 try{
  for(const opt of [0,1,2]){
   const flags=["-O"+opt,"-g2","--fflags=false"];
   const compile=(source:string)=>{
    writeFileSync(file,source);return execFileSync(compiler!,["--binary",...flags,file]);
   };
   const run=(source:string)=>{
    writeFileSync(file,source);return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
   };
   const bytes=compile(fixture),result=decompile(bytes,parseQueryOptions(new URLSearchParams()));
   if(!result.ok)throw Error(result.error);
   expect(result.validation).toEqual([]);
   expect(result.source.match(/@native\b/g)).toHaveLength(4);
   expect(result.source).toMatch(/@native\s+local function marked\(/);
   expect(result.source).not.toMatch(/@native\s+(?:local )?function ordinary\(/);
   const attributes=(bc:Uint8Array)=>{
    const {module}=decodeBytecode(bc,{opcodeEncoding:"official"});
    expect(module.prototypes[module.mainProtoId]!.flags & 4).toBe(4);
    return module.prototypes.filter(p=>nativeFunctionAttribute(module,p)).map(p=>p.debugName??"").sort();
   };
   expect(attributes(compile(result.source))).toEqual(attributes(bytes));
   expect(run(result.source)).toBe(run(fixture));
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
