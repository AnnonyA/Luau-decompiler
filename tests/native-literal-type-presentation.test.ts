import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {chunk,lit} from "../src/ast/Ast.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import type {BytecodeModule,Prototype} from "../src/decode/Prototype.js";
import {nativeTypes} from "../src/decode/TypeSignatures.js";
import {decompile,parseQueryOptions} from "../src/decompile.js";
import {omitRedundantLiteralTypes} from "../src/reconstruct/LiteralTypePresentation.js";

it("omits only redundant inferred literal types and retains unknown wire data",()=>{
 const tree=chunk([{kind:"local",names:["n","s","flag","generated"],values:[lit(3),lit("s"),lit(false),{
   kind:"call",callee:{kind:"identifier",name:"factory"},args:[],open:false,
 }],types:["number","string","boolean","Thing"]}]);
 const m=(typeInfo?:number[])=>({typesVersion:3,prototypes:[
  {id:0,maxStackSize:9,code:new Uint32Array(8),numUpvalues:0,numParams:0,
    typeInfo:typeInfo&&Uint8Array.from(typeInfo)} as Prototype,
 ]} as BytecodeModule);
 expect(omitRedundantLiteralTypes(tree,m()).body.statements[0]).toMatchObject({
  types:[undefined,undefined,undefined,"Thing"],
 });
 expect(omitRedundantLiteralTypes(tree,m([0,0,1,19,0,0,2]))).toBe(tree);
 expect(omitRedundantLiteralTypes(tree,m([0,0,1]))).toBe(tree);
});

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("keeps compiler-proven local types and removes redundant literals without wire evidence",()=>{
 const source=[
  'local function measured(input)',
  '    local counter: number = 2',
  '    if input then counter += 1 end',
  '    return counter',
  'end',
  'local function plain(input)',
  '    local score, tag, enabled = 3, "raw", true',
  '    if input then score += 1 end',
  '    print(score, tag, enabled)',
  'end',
  'print(measured(...))',
  'plain(...)',
  '',
 ].join("\n");
 const dir=mkdtempSync(join(tmpdir(),"luvex-literal-presentation-")),file=join(dir,"run.luau");
 try{
  for(const opt of [0,1,2]){
   const flags=["-O"+opt,"-g2","--fflags=false"];
   const compile=(s:string,typed:boolean)=>{
    writeFileSync(file,s);
    return execFileSync(compiler!,["--binary",...(typed?["-t1"]:["-t0"]),...flags,file]);
   };
   const invoke=(s:string)=>{
    writeFileSync(file,s);
    return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
   };
   const original=invoke(source),options=parseQueryOptions(new URLSearchParams());
   const native=compile(source,true);
   const localType=(bytes:Uint8Array)=>{
    const {module}=decodeBytecode(bytes,{opcodeEncoding:"official"});
    const m=module.prototypes.find(p=>p.debugName==="measured")!;
    return nativeTypes(m,module.typesVersion)?.locals.filter(item=>item.type==="number").length;
   };
   expect(localType(native)).toBeGreaterThan(0);
   const typed=decompile(native,options);
   const plain=decompile(compile(source,false),options);
   if(!typed.ok||!plain.ok)throw Error("native decompile failed");
   expect(typed.validation).toEqual([]);expect(plain.validation).toEqual([]);
   expect(typed.source).toMatch(/local \w+: number = 2\b/);
   expect(localType(compile(typed.source,true))).toBe(localType(native));
   expect(plain.source).not.toMatch(/local \w+: number = 2\b|\w+: number = 3\b/);
   expect(invoke(typed.source)).toBe(original);expect(invoke(plain.source)).toBe(original);
   const off=decompile(native,{...options,typeAnnotations:"off"});
   if(!off.ok)throw Error(off.error);
   expect(off.source).not.toMatch(/local \w+: number = 2\b/);
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
