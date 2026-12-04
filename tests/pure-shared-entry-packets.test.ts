import { expect,it } from "vitest";
import { rejoinPureSharedEntryPackets } from "../src/decode/PureSharedEntryPackets.ts";
import { abc,ad,decode,Opcode,proto } from "./helpers.ts";

const input=(mode:"same"|"different constant"|"poll")=>decode(proto({
  numParams:1,maxStackSize:7,instructions:[
    ad(Opcode.LOADN,1,0),
    ad(Opcode.LOADN,3,2),
    ad(Opcode.JUMPIF,0,3),                             // branch -> 6
    ad(Opcode.LOADN,2,1),
    ad(Opcode.LOADN,4,mode==="different constant"?11:10),
    ad(mode==="poll"?Opcode.JUMPBACK:Opcode.JUMP,0,2), // cold -> 8
    ad(Opcode.LOADN,2,1),
    ad(Opcode.LOADN,4,10),                             // warm header
    abc(Opcode.ADD,1,1,2),
    ad(Opcode.JUMPIFLT,1,-3),3,                        // actual repeat -> 7
    abc(Opcode.RETURN,1,5),
  ],
})).module.prototypes[0]!;

it("uses the existing repeated entry when the ordered writes are identical",()=>{
  const p=input("same"), q=rejoinPureSharedEntryPackets(p);
  expect(q).not.toBe(p);
  expect(q.instructions.find(i=>i.originalPc===2)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:6});
  expect(q.instructions.find(i=>i.originalPc===9)).toMatchObject({opcode:Opcode.JUMPIFLT,jumpTarget:7});
});

it.each(["different constant","poll"] as const)("keeps the original selector for an observable %s",mode=>{
  const p=input(mode);
  expect(rejoinPureSharedEntryPackets(p)).toBe(p);
});
