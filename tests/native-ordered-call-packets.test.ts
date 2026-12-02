import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {chunk,ident,type CallExpression,type Statement} from "../src/ast/Ast.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {Opcode} from "../src/decode/Opcode.js";
import {printLuau} from "../src/print/LuauPrinter.js";
import {recoverNativeOrderedCallPackets} from "../src/reconstruct/NativeOrderedCallPackets.js";
const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;

it.skipIf(!compiler||!vm)("recovers the complete native callee and fixed argument packet in original order",()=>{
 const dir=mkdtempSync(join(tmpdir(),"luvex-ordered-native-call-")),file=join(dir,"run.luau");
 try{
  const flags=["-O0","-g2","--fflags=false"];
  writeFileSync(file,"relay(first(), (second()))\n");
  const {module}=decodeBytecode(execFileSync(compiler!,["--binary",...flags,file]),{opcodeEncoding:"official"});
  const p=module.prototypes[module.mainProtoId]!,ops=p.instructions;
  const at=(key:string)=>ops.find(op=>{
    const k=p.constants[op.constantIndex??-1];
    return op.opcode===Opcode.GETIMPORT&&k?.kind==="import"&&k.path.length===1&&k.path[0]===key||
      op.opcode===Opcode.GETGLOBAL&&k?.kind==="string"&&k.value===key;
  })!;
  const [one,two,wide]=ops.filter(op=>op.opcode===Opcode.CALL);
  const call=(name:string,pc:number,slot:number):CallExpression=>({kind:"call",callee:ident(name),args:[],open:false,
    evaluation:{ownerProtoId:p.id,pc,operandPcs:[slot]}});
  const sink:CallExpression={kind:"call",callee:ident("snapshot"),args:[ident("x"),ident("y")],open:false,
    evaluation:{ownerProtoId:p.id,pc:wide!.pc,operandPcs:[at("relay").pc,one!.pc,two!.pc]}};
  const declarations:Statement[]=[
    {kind:"local",names:["snapshot"],values:[ident("relay")]},
    {kind:"local",names:["x"],values:[call("first",one!.pc,at("first").pc)]},
    {kind:"local",names:["y"],values:[call("second",two!.pc,at("second").pc)]},
  ];
  const pre=chunk([...declarations,{kind:"expression-stmt",expression:sink}]);
  const after=recoverNativeOrderedCallPackets(pre,module);
  expect(after.body.statements).toHaveLength(1);
  expect(printLuau(after)).toBe("relay(first(), (second()))\n");
  const negative=chunk([...declarations,{kind:"expression-stmt",expression:{...sink,args:[ident("y"),ident("x")]}}]);
  expect(recoverNativeOrderedCallPackets(negative,module)).toBe(negative);
  const run=(src:string)=>{
   writeFileSync(file,`local f=assert(loadstring(${JSON.stringify(src)},"subject"))
setfenv(f,setmetatable({}, {__index=function(_,key)
 print("lookup",key)
 if key=="relay" then return function(...)print(select("#",...), ...)end end
 if key=="first" then return function()print("first");return "one",nil,4 end end
 if key=="second" then return function()print("second");return nil,7,nil end end
end}))
f()`);
   return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
  };
  const trace=run(printLuau(pre));
  expect(run(printLuau(after))).toBe(trace);
  expect(trace).toBe("lookup\trelay\nlookup\tfirst\nfirst\nlookup\tsecond\nsecond\n2\tone\tnil\n");
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it.skipIf(!compiler||!vm)("an exact open final argument remains open when the fixed prefix is recomposed",()=>{
 const dir=mkdtempSync(join(tmpdir(),"luvex-open-argument-packet-")),file=join(dir,"run.luau");
 try{
  const flags=["-O0","-g2","--fflags=false"];
  writeFileSync(file,"relay(first(), many())\n");
  const {module}=decodeBytecode(execFileSync(compiler!,["--binary",...flags,file]),{opcodeEncoding:"official"});
  const p=module.prototypes[module.mainProtoId]!,ops=p.instructions;
  const at=(key:string)=>ops.find(op=>{
    const k=p.constants[op.constantIndex??-1];
    return op.opcode===Opcode.GETIMPORT&&k?.kind==="import"&&k.path[0]===key||
      op.opcode===Opcode.GETGLOBAL&&k?.kind==="string"&&k.value===key;
  })!;
  const [one,tail,wide]=ops.filter(op=>op.opcode===Opcode.CALL);
  expect(wide!.b).toBe(0);expect(tail!.c).toBe(0);
  const invoke=(name:string,pc:number):CallExpression=>({kind:"call",callee:ident(name),args:[],open:false,
    evaluation:{ownerProtoId:p.id,pc,operandPcs:[at(name).pc]}});
  const sink:CallExpression={kind:"call",callee:ident("snapshot"),args:[ident("fixed"),invoke("many",tail!.pc)],open:true,
    evaluation:{ownerProtoId:p.id,pc:wide!.pc,operandPcs:[at("relay").pc,one!.pc,tail!.pc]}};
  const input=chunk([
    {kind:"local",names:["snapshot"],values:[ident("relay")]},
    {kind:"local",names:["fixed"],values:[invoke("first",one!.pc)]},
    {kind:"expression-stmt",expression:sink},
  ]);
  const output=recoverNativeOrderedCallPackets(input,module);
  expect(printLuau(output)).toBe("relay(first(), many())\n");
  const wrong=chunk([...input.body.statements.slice(0,2),{kind:"expression-stmt",expression:{...sink,open:false}}]);
  expect(recoverNativeOrderedCallPackets(wrong,module)).toBe(wrong);
  const run=(s:string)=>{
   writeFileSync(file,`local fn=assert(loadstring(${JSON.stringify(s)},"source"))
setfenv(fn,setmetatable({first=function()print("first");return 1 end,many=function()print("tail");return nil,7,nil end,
 relay=function(...)print("pack",select("#",...),...)end},{__index=getfenv()}))
fn()`);
   return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
  };
  expect(run(printLuau(output))).toBe(run(printLuau(input)));
  expect(run(printLuau(output))).toBe("first\ntail\npack\t4\t1\tnil\t7\tnil\n");
 }finally{rmSync(dir,{recursive:true,force:true});}
});
