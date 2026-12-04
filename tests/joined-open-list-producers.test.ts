import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
import {joinCopiedOpenListProducers} from "../src/decode/JoinedOpenListProducers.js";
import {abc,ad,compile,decode,importConst,Opcode,proto,strings} from "./helpers.ts";

const input=(variant:"same"|"arity"|"poll")=>proto({
  numParams:2,
  instructions:[
    abc(Opcode.NEWTABLE,2,0,0),0,
    ad(Opcode.JUMPIF,0,4), // 2 -> 7
    abc(Opcode.MOVE,3,1),
    ad(Opcode.LOADN,4,11),
    abc(Opcode.CALL,3,2,0),
    ad(variant==="poll"?Opcode.JUMPBACK:Opcode.JUMP,0,3), // 6 -> 10
    abc(Opcode.MOVE,3,1),
    ad(Opcode.LOADN,4,22),
    abc(Opcode.CALL,3,variant==="arity"?1:2,0),
    abc(Opcode.SETLIST,2,3,0),1,
    abc(Opcode.RETURN,2,2),
  ],
});

it.each(["same","arity","poll"] as const)("shares only exact open producers (%s)",variant=>{
  const {module}=decode(input(variant));
  const p=module.prototypes[module.mainProtoId]!;
  const q=joinCopiedOpenListProducers(p);
  if(variant!=="same"){expect(q).toBe(p);return;}
  expect(q).not.toBe(p);
  expect(q.instructions.find(i=>i.pc===9)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:5});
  expect(q.instructions.find(i=>i.pc===8)).toMatchObject({opcode:Opcode.LOADN,d:22});
  expect(q.instructions.find(i=>i.pc===10)).toMatchObject({opcode:Opcode.SETLIST,b:3,c:0});
});

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("calls the chosen path once and preserves a hole in the open list",()=>{
  const vm=process.env.LUVEX_NATIVE_LUAU!;
  const entry=proto({children:[input("same")],instructions:[
    ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2),
  ]});
  const result=decompile(compile(entry),{opcodeEncoding:"official"});
  if(!result.ok)throw Error(result.error);
  const dir=mkdtempSync(join(tmpdir(),"luvex-joined-open-list-"));
  try {
    const src=join(dir,"run.luau");
    writeFileSync(src,"local run=(function()\n"+result.source+
      "\nend)()\nfor _, flag in {false,true} do local calls=0; local t=run(flag,function(x) calls+=1; return x,nil,x+100,nil end); print(calls,table.unpack(t,1,4)) end\n");
    expect(execFileSync(vm,[src],{encoding:"utf8",timeout:10000})).toBe(
      "1\t11\tnil\t111\tnil\n1\t22\tnil\t122\tnil\n");
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it.each(["same","different builtin","different lookup"] as const)(
  "preserves fast and slow lanes together (%s)",variant=>{
    const importArgs=0x80000400;
    const {module}=decode(proto({
      numParams:1,
      constants:[...strings("string","byte","AB","XYZ"),importConst(["string","byte"])],
      instructions:[
        abc(Opcode.NEWTABLE,2,0,0),0,
        ad(Opcode.JUMPIF,0,7), // 2 -> 10
        ad(Opcode.LOADK,4,2),
        abc(Opcode.FASTCALL,41,0,2),
        ad(Opcode.GETIMPORT,3,4),importArgs,
        abc(Opcode.CALL,3,2,0),
        abc(Opcode.NOP,0),
        ad(Opcode.JUMP,0,6), // 9 -> 16
        ad(Opcode.LOADK,4,3),
        abc(Opcode.FASTCALL,variant==="different builtin"?40:41,0,2),
        ad(Opcode.GETIMPORT,3,4),variant==="different lookup"?0x80000800:importArgs,
        abc(Opcode.CALL,3,2,0),
        abc(Opcode.NOP,0),
        abc(Opcode.SETLIST,2,3,0),1,
        abc(Opcode.RETURN,2,2),
      ],
    }));
    const p=module.prototypes[module.mainProtoId]!;
    const q=joinCopiedOpenListProducers(p);
    if(variant!=="same"){expect(q).toBe(p);return;}
    expect(q).not.toBe(p);
    expect(q.instructions.find(i=>i.pc===11)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:4});
    expect(q.instructions.find(i=>i.pc===4)).toMatchObject({opcode:Opcode.FASTCALL,jumpTarget:8});
    expect(q.instructions.find(i=>i.pc===5)).toMatchObject({opcode:Opcode.GETIMPORT,aux:importArgs});
  });
