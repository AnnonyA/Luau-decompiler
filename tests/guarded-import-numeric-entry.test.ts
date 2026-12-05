import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
import {joinCopiedNumericCallBody} from "../src/decode/LoopEntryGuards.js";
import {CaptureType} from "../src/decode/Opcode.js";
import {abc,ad,compile,decode,Opcode,proto,strings} from "./helpers.ts";

const child=(variant:"same"|"different upvalue"|"live scratch"|"changed guard")=>proto({
  numParams:3,numUpvalues:2,maxStackSize:11,constants:strings("type"),
  instructions:[
    abc(Opcode.MOVE,3,2),ad(Opcode.LOADN,4,1),ad(Opcode.LOADN,5,1),
    ad(Opcode.FORNPREP,3,17),ad(Opcode.JUMPIF,0,4), // -> 21 and 9
    abc(Opcode.GETGLOBAL,6,0,0),0,abc(Opcode.GETUPVAL,7,0),ad(Opcode.JUMP,0,9), // -> 18
    abc(Opcode.GETGLOBAL,6,0,0),0,abc(Opcode.MOVE,8,1),
    ad(Opcode.JUMPIFNOT,8,1),abc(Opcode.GETUPVAL,variant==="changed guard"?8:9,0),
    ad(Opcode.JUMPIFNOT,8,2),abc(Opcode.MOVE,7,variant==="changed guard"?8:9),ad(Opcode.JUMP,0,1),
    abc(Opcode.GETUPVAL,7,variant==="different upvalue"?1:0),
    abc(Opcode.CALL,6,2,2),abc(Opcode.MOVE,10,variant==="live scratch"?8:6),
    ad(Opcode.FORNLOOP,3,-12),abc(Opcode.RETURN,10,2),
  ],
});
const input=(variant:Parameters<typeof child>[0])=>proto({children:[child(variant)],instructions:[
  ad(Opcode.LOADN,1,42),ad(Opcode.LOADN,2,43),
  ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.CAPTURE,CaptureType.VAL,1),abc(Opcode.CAPTURE,CaptureType.VAL,2),
  abc(Opcode.RETURN,0,2),
]});

it.each(["same","different upvalue","live scratch","changed guard"] as const)
("joins an import entry only when its capture read and observable register writes match (%s)",variant=>{
  const {module}=decode(input(variant));
  const p=module.prototypes[module.prototypes[module.mainProtoId]!.childProtoIds[0]!]!;
  const out=joinCopiedNumericCallBody(p,true);
  if(variant!=="same"){expect(out).toBe(p);return;}
  expect(out.instructions.find(i=>i.pc===4)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:9});
  expect(out.instructions.find(i=>i.pc===20)).toMatchObject({opcode:Opcode.FORNLOOP,jumpTarget:9});
});

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("runs the guarded import loop for both initial and private guard values",()=>{
  const result=decompile(compile(input("same")),{opcodeEncoding:"official"});
  if(!result.ok)throw Error(result.error);
  const dir=mkdtempSync(join(tmpdir(),"luvex-guarded-import-entry-"));
  try{
    const path=join(dir,"run.luau");
    writeFileSync(path,"local run=(function()\n"+result.source+"\nend)()\n"+
      "for _, a in {true,false} do for _, b in {true,false} do print(run(a,b,3)) end end\n");
    expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!,[path],{encoding:"utf8",timeout:10000})).toBe(
      "number\nnumber\nnumber\nnumber\n");
  }finally{rmSync(dir,{recursive:true,force:true});}
});
