import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {chunk,ident,type CallExpression,type Statement} from "../src/ast/Ast.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {Opcode} from "../src/decode/Opcode.js";
import {printLuau} from "../src/print/LuauPrinter.js";
import {recoverNativeSnapshotAliases} from "../src/reconstruct/NativeSnapshotAliases.js";
const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;

it.skipIf(!compiler||!vm)("coalesces a scratch MOVE across a callback, but never a real snapshot of a written cell",()=>{
 const dir=mkdtempSync(join(tmpdir(),"luvex-native-alias-")),file=join(dir,"sample.luau");
 try{
  const old="local source = obtain()\nlocal copy = source\nstep()\nreport(copy)\n";
  const flags=["-O0","-g2","--fflags=false"];
  writeFileSync(file,old);
  const {module}=decodeBytecode(execFileSync(compiler!,["--binary",...flags,file]),{opcodeEncoding:"official"});
  const main=module.prototypes[module.mainProtoId]!,source=main.instructions.find(op=>op.opcode===Opcode.CALL)!;
  const copy=main.instructions.find(op=>op.opcode===Opcode.MOVE&&op.b===source.a)!;
  const call=(name:string,args:CallExpression["args"]=[]):CallExpression=>({kind:"call",callee:ident(name),args,open:false});
  const bind=(name:string,value:CallExpression|ReturnType<typeof ident>,pc:number,register:number):Statement=>
    ({kind:"local",names:[name],values:[value],definition:{prototypeId:main.id,pc,register}});
  const original=chunk([
    bind("source",call("obtain"),source.pc,source.a),
    bind("copy",ident("source"),copy.pc,copy.a),
    {kind:"expression-stmt",expression:call("step")},
    {kind:"expression-stmt",expression:call("report",[ident("copy")])},
  ]);
  const next=recoverNativeSnapshotAliases(original,module);
  expect(next.body.statements).toHaveLength(3);
  expect(printLuau(next)).toContain("step()\nreport(source)");
  const assigned=chunk([...original.body.statements.slice(0,3),
    {kind:"assign",targets:[ident("source")],values:[call("obtain")]},original.body.statements[3]!]);
  expect(recoverNativeSnapshotAliases(assigned,module)).toBe(assigned);
  const run=(code:string)=>{
   writeFileSync(file,`local fn=assert(loadstring(${JSON.stringify(code)},"subject"))
local obj={v=7}
setfenv(fn,setmetatable({obtain=function()print("initial");return obj end,step=function()print("step");obj.v=9 end,
 report=function(x)print(x==obj,x.v)end},{__index=getfenv()}))
fn()`);
   return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
  };
  expect(run(printLuau(next))).toBe(run(printLuau(original)));
  expect(run(printLuau(next))).toBe("initial\nstep\ntrue\t9\n");
 }finally{rmSync(dir,{recursive:true,force:true});}
});
