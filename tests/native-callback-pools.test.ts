import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {Opcode} from "../src/decode/Opcode.js";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
const head=[
 'marker = "default"',
 'local function apply(obj)',
 '    return (obj:transform("input", function() return marker end))',
 'end',
 'local previous',
 'local receiver = {}',
 'function receiver:transform(label, cb)',
 '    print(label, debug.info(2, "n"), previous == cb, cb())',
 '    _G.setfenv(cb, setmetatable({marker = label}, {__index = _G.getfenv(cb)}))',
 '    previous = cb',
 '    return cb(), nil, "ignored"',
 'end',
];
function callbackGroups(bytes:Uint8Array){
 const m=decodeBytecode(bytes,{opcodeEncoding:"official"}).module;
 const main=m.prototypes[m.mainProtoId]!,found=new Map<number,number[]>();
 for(const [index,i] of main.instructions.entries()){
  const name=main.instructions[index+1],call=main.instructions[index+2];
  if(i.opcode!==Opcode.DUPCLOSURE||name?.opcode!==Opcode.NAMECALL||call?.opcode!==Opcode.CALL||
     main.constants[name.constantIndex??-1]?.kind!=="string"||name.a+3!==i.a)continue;
  const rows=found.get(i.d)??[];rows.push(call.b,call.c);found.set(i.d,rows);
 }
 return [...found.values()];
}
it.skipIf(!compiler||!vm)("reuses the original native callback pool without adding a wrapper frame",()=>{
 const dir=mkdtempSync(join(tmpdir(),"luvex-native-callback-pool-")),file=join(dir,"run.luau");
 try{
  for(const debug of [1,2]){
   const flags=["-O2","-g"+debug,"--fflags=false"];
   const compile=(s:string)=>{
    writeFileSync(file,s);return execFileSync(compiler!,["--binary",...flags,file]);
   };
   const run=(s:string)=>{
    writeFileSync(file,s);return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
   };
   const source=[...head,'print("first", apply(receiver))','print("second", apply(receiver))','print("third", apply(receiver))',""].join("\n");
   const bytes=compile(source);
   const result=decompile(bytes,parseQueryOptions(new URLSearchParams()));
   if(!result.ok)throw Error(result.error);
   expect(result.validation).toEqual([]);
   expect(result.source).toContain("--!optimize 2");
   expect(result.source.match(/\bapply\(/g)).toHaveLength(4);
   expect(callbackGroups(bytes)).toContainEqual([4,2,4,2,4,2]);
   expect(callbackGroups(compile(result.source))).toEqual(callbackGroups(bytes));
   expect(run(result.source)).toBe(run(source));
   const onlyOne=[...head,'print("first", apply(receiver))',
    'print("other", (receiver:transform("input", function() return marker end)))',""].join("\n");
   const negative=decompile(compile(onlyOne),parseQueryOptions(new URLSearchParams()));
   if(!negative.ok)throw Error(negative.error);
   expect(negative.source).not.toContain("--!optimize 2");
   expect(run(negative.source)).toBe(run(onlyOne));
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
