import {expect,it} from "vitest";
import {splitLoopEntryGuards} from "../src/decode/LoopEntryGuards.ts";
import {abc,ad,decode,Opcode,proto} from "./helpers.ts";

it.each(["same suffix","different increment","different constant","different continue","native poll"] as const)(
 "joins an initial guard suffix only to an identical direct repeat body (%s)",variant=>{
  const n=Opcode;
  const {module}=decode(proto({numParams:1,maxStackSize:5,constants:[
   {kind:"number",value:1},{kind:"number",value:2},
  ],instructions:[
   ad(n.LOADN,2,0),abc(n.ADDK,2,2,0),ad(n.LOADN,3,2),ad(n.JUMPIFEQ,2,3),3, // 3->7
   ad(n.LOADN,4,11),ad(n.JUMP,0,0), // 6->7
   ad(n.JUMPIFLE,0,8),2, // 7->16
   abc(n.ADDK,2,2,variant==="different increment"?1:0),ad(n.LOADN,3,variant==="different constant"?3:2),
   ad(n.JUMPIFEQ,2,variant==="different continue"?-7:-5),3, // 11->7 (or 5)
   ad(variant==="native poll"?n.JUMPBACK:n.JUMP,0,-9),abc(n.NOP),abc(n.NOP), // 13->5
   abc(n.RETURN,2,2),
  ]}));
  const input=module.prototypes[module.mainProtoId]!;
  const result=splitLoopEntryGuards(input);
  const entry=result.instructions.find(i=>i.pc===1);
  if(variant!=="same suffix"){expect(entry?.opcode).toBe(n.ADDK);return;}
  expect(entry).toMatchObject({opcode:n.JUMP,jumpTarget:9});
  expect(result.code[0]).toBe(input.code[0]);
  expect([...result.code.slice(2)]).toEqual([...input.code.slice(2)]);
 });
