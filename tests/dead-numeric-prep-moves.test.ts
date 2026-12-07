import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { removeDeadNumericPrepMoves } from "../src/decode/RemoveDeadNumericPrepMoves.js";
import { abc, ad, compile, decode, Opcode, proto, sourceOf, strings } from "./helpers.ts";

function input(kind:"dead"|"live"|"dependent"|"reassigned") {
  const hops=[abc(Opcode.MOVE,6,1)];
  if(kind==="dependent")hops.push(abc(Opcode.MOVE,7,6));
  const child=proto({numParams:2,maxStackSize:8,instructions:[
    ad(Opcode.LOADN,2,0),abc(Opcode.MOVE,3,0),ad(Opcode.LOADN,4,1),ad(Opcode.LOADN,5,1),
    ...(kind==="reassigned"?[ad(Opcode.LOADN,1,44)]:[]),
    ad(Opcode.FORNPREP,3,hops.length+2),...hops,
    abc(Opcode.ADD,2,2,5),ad(Opcode.FORNLOOP,3,-2),
    abc(Opcode.RETURN,kind==="dependent"?7:kind==="live"?6:2,2),
  ]});
  const instructions=[ad(Opcode.NEWCLOSURE,0,0)];
  for(const n of [3,0,1])instructions.push(abc(Opcode.GETGLOBAL,1),0,abc(Opcode.MOVE,2,0),
    ad(Opcode.LOADN,3,n),ad(Opcode.LOADN,4,17),abc(Opcode.CALL,2,3,2),abc(Opcode.CALL,1,2,1));
  instructions.push(abc(Opcode.RETURN,0,1));
  return proto({children:[child],constants:strings("print"),instructions});
}

it("reconnects numeric prep across a discarded parameter copy without changing the zero-trip exit",()=>{
  const root=input("dead"), before=decode(root).module.prototypes[0]!;
  const after=removeDeadNumericPrepMoves(before);
  expect(after).not.toBe(before);
  expect(after.instructions.find(i=>i.pc===5)?.opcode).toBe(Opcode.NOP);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-numeric-dead-bridge-"));
  try {
    const original=join(dir,"input.luauc"), emitted=join(dir,"rebuilt.luau");
    writeFileSync(original,compile(root)); writeFileSync(emitted,sourceOf(root));
    const run=(p:string)=>execFileSync(vm,[p],{encoding:"utf8",timeout:5000});
    expect(run(original)).toBe("6\n0\n1\n");
    expect(run(emitted)).toBe(run(original));
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it.each(["live","dependent","reassigned"] as const)("preserves a %s copy",kind=>{
  const before=decode(input(kind)).module.prototypes[0]!;
  expect(removeDeadNumericPrepMoves(before)).toBe(before);
});
