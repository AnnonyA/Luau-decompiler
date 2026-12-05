import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
import {factorVarargConsumerJoin} from "../src/decode/NormalizeControlFlow.js";
import {encodeE} from "../src/decode/Opcode.js";
import {abc,ad,compile,decode,Opcode,proto} from "./helpers.ts";

const input=(variant:"same"|"different start"|"poll")=>proto({
  numParams:2,isVararg:true,maxStackSize:9,
  instructions:[
    abc(Opcode.PREPVARARGS,2),abc(Opcode.MOVE,2,1),
    ad(Opcode.JUMPIFNOT,0,3), // -> 6
    ad(Opcode.LOADN,3,1),abc(Opcode.GETVARARGS,4,0),
    variant==="poll"?encodeE(Opcode.JUMPX,3):ad(Opcode.JUMP,0,3), // -> 9
    ad(Opcode.LOADN,3,2),abc(Opcode.GETVARARGS,variant==="different start"?5:4,0),
    ad(Opcode.JUMP,0,0), // -> 9
    abc(Opcode.CALL,2,0,0),
    abc(Opcode.RETURN,2,0),
  ],
});

it.each(["same","different start","poll"] as const)
("shares only equivalent open varargs on ordinary incoming routes (%s)",variant=>{
  const {module}=decode(input(variant));
  const p=module.prototypes[module.mainProtoId]!,out=factorVarargConsumerJoin(p);
  if(variant!=="same"){expect(out).toBe(p);return;}
  expect(out.instructions.filter(i=>i.opcode===Opcode.GETVARARGS)).toHaveLength(1);
  expect(out.instructions.find(i=>i.pc===9)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:11});
  expect(out.instructions.find(i=>i.pc===11)).toMatchObject({opcode:Opcode.GETVARARGS,a:4,b:0});
  expect(out.instructions.find(i=>i.pc===12)).toMatchObject({opcode:Opcode.CALL,a:2,b:0,c:0});
});

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("preserves branch effects and every argument, including trailing nil",()=>{
  const result=decompile(compile(proto({children:[input("same")],instructions:[
    ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2),
  ]})), {opcodeEncoding:"official"});
  if(!result.ok)throw Error(result.error);
  const dir=mkdtempSync(join(tmpdir(),"luvex-vararg-consumer-join-"));
  try{
    const path=join(dir,"run.luau");
    writeFileSync(path,"local run=(function()\n"+result.source+"\nend)()\n"+
      "local function report(...) return select('#', ...), ... end\n"+
      "for _,flag in {true,false} do print(run(flag,report)); print(run(flag,report,10,nil,30,nil)) end\n");
    expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!,[path],{encoding:"utf8",timeout:10000})).toBe(
      "1\t1\n5\t1\t10\tnil\t30\tnil\n1\t2\n5\t2\t10\tnil\t30\tnil\n");
  }finally{rmSync(dir,{recursive:true,force:true});}
});
