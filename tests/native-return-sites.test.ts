import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {Opcode} from "../src/decode/Opcode.js";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("distinguishes multiple one-value exits and a shared expression return",()=>{
 const fixture=[
  'local function split(flag, left, right)',
  '    if flag then',
  '        return left',
  '    else',
  '        return (right())',
  '    end',
  'end',
  'local function joined(flag, left, right)',
  '    return if flag then',
  '        left()',
  '    else right()',
  'end',
  'local function separateRegistersMatch(flag)',
  '    if flag then',
  '        return 2',
  '    end',
  '    return 3',
  'end',
  'local function sharedRegister(flag)',
  '    return if flag then',
  '        2',
  '    else 3',
  'end',
  'local function unpacked(flag, next)',
  '    if flag then return next() end',
  '    return nil, 7, nil',
  'end',
  'local function left() print("left"); return nil, 42, nil end',
  'local function right() print("right"); return false, 13, nil end',
  'local flag = ... ~= nil',
  'print("split", select("#", split(flag, left, right)), split(not flag, left, right) == left)',
  'print("joined", select("#", joined(flag, left, right)), joined(not flag, left, right))',
  'print("physical", separateRegistersMatch(flag), sharedRegister(not flag))',
  'print("unpacked", select("#", unpacked(flag, left)), unpacked(not flag, left))',
  '',
 ].join("\n");
 const dir=mkdtempSync(join(tmpdir(),"luvex-native-returns-")),file=join(dir,"run.luau");
 try{
  for(const opt of [0,1,2])for(const debug of [1,2]){
   const flags=["-O"+opt,"-g"+debug,"--fflags=false"];
   const compile=(source:string)=>{
    writeFileSync(file,source);return execFileSync(compiler!,["--binary",...flags,file]);
   };
   const run=(source:string)=>{
    writeFileSync(file,source);return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
   };
   const bytes=compile(fixture),out=decompile(bytes,parseQueryOptions(new URLSearchParams()));
   if(!out.ok)throw Error(out.error);
   expect(out.validation).toEqual([]);
   const returns=(bc:Uint8Array,name:string)=>{
    const {module}=decodeBytecode(bc,{opcodeEncoding:"official"});
    return module.prototypes.find(p=>p.debugName===name)!.instructions.filter(i=>i.opcode===Opcode.RETURN).map(i=>i.b);
   };
   const rebuilt=compile(out.source);
   expect(returns(bytes,"split")).toEqual([2,2]);
   expect(returns(bytes,"joined").every(b=>b===2)).toBe(true);
   expect(returns(rebuilt,"split")).toEqual([2,2]);
   expect(returns(rebuilt,"joined")).toEqual(returns(bytes,"joined"));
   const ops=(bc:Uint8Array,name:string)=>{
    const {module}=decodeBytecode(bc,{opcodeEncoding:"official"});
    return module.prototypes.find(p=>p.debugName===name)!.instructions.filter(i=>i.opcode===Opcode.RETURN);
   };
   if(opt===0){
    expect(ops(bytes,"separateRegistersMatch").map(i=>i.a)).toEqual([1,1]);
    expect(ops(rebuilt,"separateRegistersMatch").map(i=>i.a)).toEqual([1,1]);
    expect(ops(rebuilt,"sharedRegister")).toHaveLength(1);
   }
   expect(out.source).toMatch(/return if .* then .* else/);
   expect(returns(rebuilt,"unpacked")).toEqual(returns(bytes,"unpacked"));
   expect(run(out.source)).toBe(run(fixture));
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
