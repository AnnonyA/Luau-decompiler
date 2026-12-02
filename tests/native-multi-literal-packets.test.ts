import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("groups a witnessed all-literal initializer without changing capture or scalar arity",()=>{
 const fixture=(locals:string)=>[
  "local function build()",
  locals,
  "    local function inner(delta)",
  "        a += delta",
  "        b ..= tostring(delta)",
  "        c = not c",
  "        local old = d",
  "        d = delta",
  "        return a,b,c,old",
  "    end",
  "    return inner",
  "end",
  "local f=build()",
  "local g=build()",
  "print(f(7))",
  "print(f(8))",
  "print(g(9))",
  "",
 ].join("\n");
 const dir=mkdtempSync(join(tmpdir(),"luvex-literal-packets-")),file=join(dir,"run.luau");
 try{
  for(const opt of [0,1,2]){
   const flags=["-O"+opt,"-g1","--fflags=false"];
   const compile=(s:string)=>{
    writeFileSync(file,s);
    return execFileSync(compiler!,["--binary",...flags,file]);
   };
   const run=(s:string)=>{
    writeFileSync(file,s);
    return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
   };
   const captures=(bytes:Uint8Array)=>decodeBytecode(bytes,{opcodeEncoding:"official"}).module.prototypes
    .flatMap(p=>p.instructions.flatMap(i=>i.capture?[i.capture.type]:[]));
   const input=fixture('    local a,b,c,d=13, "text", false, nil');
   const bytes=compile(input);
   const result=decompile(bytes,parseQueryOptions(new URLSearchParams()));
   if(!result.ok)throw Error(result.error);
   expect(result.validation).toEqual([]);
   if(opt===0)expect(result.source).toMatch(/local [^\n=]*,[^\n=]*,[^\n=]*,[^\n=]* = 13, "text", false, nil/);
   expect(run(result.source)).toBe(run(input));
   expect(captures(compile(result.source))).toEqual(captures(bytes));
   const input2=fixture('    local a=13\n    local b="text"\n    local c=false\n    local d=nil');
   const result2=decompile(compile(input2),parseQueryOptions(new URLSearchParams()));
   if(!result2.ok)throw Error(result2.error);
   expect(result2.source).not.toMatch(/= 13, "text", false, nil/);
   expect(run(result2.source)).toBe(run(input2));
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
