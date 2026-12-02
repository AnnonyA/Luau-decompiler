import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {Opcode} from "../src/decode/Opcode.js";
import {decompile,parseQueryOptions} from "../src/decompile.js";
import {printLuau} from "../src/print/LuauPrinter.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
const setup=[
  'local function forward(callback, x) return callback(x) end',
  'local function callback(x) return debug.info(2, "n"), nil, x, nil end',
];
const child=(initial:string,identity:string)=>[
  'local function child(x)',
  initial,
  'local a,b,c,d = (true and forward)(callback,x)',
  'local e,f,g,h = (true and forward)(callback,x+1)',
  'local i,j,k,l = (true and forward)(callback,x+2)',
  `return ${identity}, a,b,c,d,e,f,g,h,i,j,k,l,(true and forward)(callback,x+3)`,
  'end',
];
const outer=[
  'local a,b,c,d=(true and forward)(callback,3)',
  'local e,f,g,h=(true and forward)(callback,4)',
  'local i,j,k,l=(true and forward)(callback,5)',
  'local m,n,o,p=(true and forward)(callback,6)',
  'print(a,b,c,d,e,f,g,h,i,j,k,l,m,n,o,p)',
  'print(child(7))',
];
function structure(bytes:Uint8Array){
  const decoded=decodeBytecode(bytes,{opcodeEncoding:"official"});
  return decoded.module.prototypes.map(p=>({
    name:p.debugName,
    captures:p.instructions.flatMap(i=>i.capture?[i.capture.type]:[]),
    upvalues:p.upvalueNames,
    calls:p.instructions.filter(i=>i.opcode===Opcode.CALL).map(i=>[i.b,i.c]),
  }));
}
it.skipIf(!compiler||!vm)("preserves immutable captures and call frames while reusing a bound callee",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-callee-alias-")),file=join(dir,"fixture.luau");
  try{
    for(const opt of [0,1,2]){
      const flags=["-O"+opt,"-g2","--fflags=false"];
      const compile=(s:string)=>{
        writeFileSync(file,s);
        return execFileSync(compiler!,["--binary",...flags,file]);
      };
      const run=(s:string)=>{
        writeFileSync(file,s);
        return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
      };
      const input=[...setup,...child("local saved = forward","saved == forward"),...outer,""].join("\n");
      const bytes=compile(input);
      const result=decompile(bytes,parseQueryOptions(new URLSearchParams()));
      if(!result.ok)throw Error(result.error);
      expect(result.validation).toEqual([]);
      // Without an original-mode directive, this group requires a
      // first-capture-safe assigned alias even when the input was O0.
      const portable = printLuau(result.ast);
      expect(portable).toMatch(/local forwardCall\n\s+forwardCall = forward/);
      expect(portable.match(/\bforwardCall\(callback,/g)).toHaveLength(4);
      if (opt===0) {
        expect(result.source).toContain("--!optimize 0");
        expect(result.source).not.toContain("forwardCall");
      } else {
        expect(result.source).toMatch(/local forwardCall\n\s+forwardCall = forward/);
        expect(result.source.match(/\bforwardCall\(callback,/g)).toHaveLength(4);
      }
      expect(run(result.source)).toBe(run(input));
      expect(structure(compile(result.source))).toEqual(structure(bytes));

      const altered=[...setup,...child("local saved = callback","saved == callback"),'print(child(7))',""].join("\n");
      const negative=decompile(compile(altered),parseQueryOptions(new URLSearchParams()));
      if(!negative.ok)throw Error(negative.error);
      expect(negative.source).not.toContain("forwardCall");
      expect(run(negative.source)).toBe(run(altered));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
