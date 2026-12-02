import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {nativeParameterTypes} from "../src/decode/TypeSignatures.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {decompile,parseQueryOptions} from "../src/decompile.js";
import type {Prototype} from "../src/decode/Prototype.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it("rejects malformed or incompatible type records and respects raw optional flags",()=>{
 const p=(typeInfo:number[])=>({typeInfo:Uint8Array.from(typeInfo),numParams:3,numUpvalues:0,maxStackSize:5,
   code:new Uint32Array(10)} as Prototype);
 expect(nativeParameterTypes(p([5,3,2,129,15]),1)).toEqual(["number","boolean?",undefined]);
 for(const version of [2,3]){
   expect(nativeParameterTypes(p([5,0,1,5,3,3,4,133,2,4,2,3]),version))
     .toEqual(["string","{ [any]: any }","((...any) -> ...any)?"]);
   expect(nativeParameterTypes(p([5,0,1,5,3,3,4,133,2,4,2]),version)).toBeUndefined();
   expect(nativeParameterTypes(p([5,1,0,5,3,3,4,133,2]),version)).toBeUndefined();
   expect(nativeParameterTypes(p([5,0,1,5,3,3,4,133,2,5,2,3]),version)).toBeUndefined();
 }
 expect(nativeParameterTypes(p([5,3,2,129,15]),0)).toBeUndefined();
});

it.skipIf(!compiler||!vm)("preserves actual native typed parameter positions without adding type aliases",()=>{
 const fixture=[
  'local function typed(x:number, y:string, flag:boolean?, val:buffer, tbl:{[any]:any}, cb:(number)->number)',
  '    local size: number = buffer.len(val)',
  '    print(x, y, flag, size, #tbl, cb(x),size)',
  'end',
  'typed(4, "tag", nil, buffer.create(3), {1,2}, function(n) return n+2 end)',
  '',
 ].join("\n");
 const dir=mkdtempSync(join(tmpdir(),"luvex-wire-types-")),file=join(dir,"run.luau");
 try{
  for(const opt of [0,1,2]){
   const flags=["-O"+opt,"-g2","--fflags=false"];
   const compile=(source:string)=>{
    writeFileSync(file,source);return execFileSync(compiler!,["--binary","-t1",...flags,file]);
   };
   const run=(source:string)=>{
    writeFileSync(file,source);return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
   };
   const bytes=compile(fixture),result=decompile(bytes,parseQueryOptions(new URLSearchParams()));
   if(!result.ok)throw Error(result.error);
   expect(result.validation).toEqual([]);
   if(opt===0)expect(result.source).toContain("local size: number");
   expect(result.source).toMatch(/typed\(x: number, y: string, flag: boolean\?, val: buffer, tbl: \{ \[any\]: any \}, cb: \(\.\.\.any\) -> \.\.\.any\)/);
   const types=(bc:Uint8Array)=>{
    const {module}=decodeBytecode(bc,{opcodeEncoding:"official"});
    const p=module.prototypes.find(p=>p.debugName==="typed")!;
    return nativeParameterTypes(p,module.typesVersion);
   };
   expect(types(compile(result.source))).toEqual(types(bytes));
   expect(run(result.source)).toBe(run(fixture));
   const no=decompile(bytes,{...parseQueryOptions(new URLSearchParams()),typeAnnotations:"off"});
   if(!no.ok)throw Error(no.error);
   expect(no.source).not.toContain("local size: number");
   expect(no.source).not.toMatch(/typed\(x: number/);
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
