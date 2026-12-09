import {expect,it} from "vitest";
import {splitLoopEntryGuards} from "../src/decode/LoopEntryGuards.ts";
import {encodeE} from "../src/decode/Opcode.ts";
import {abc,ad,decode,Opcode,proto} from "./helpers.ts";

it.each(["same canonical body","other increment","no length condition","polling adapter"] as const)(
 "matches both external copies to the ordinary native repeat bridge (%s)",variant=>{
  const n=Opcode;
  const {module}=decode(proto({numParams:2,maxStackSize:6,constants:[
   {kind:"number",value:1},{kind:"number",value:2},
  ],instructions:[
   ad(n.LOADN,2,0),ad(n.JUMPIF,0,14), // 1->16
   abc(n.ADDK,2,2,0),abc(n.GETTABLE,3,1,2),ad(n.JUMP,0,6),abc(n.NOP),abc(n.NOP), // 4->11
   abc(n.ADDK,2,2,0),abc(n.GETTABLE,3,1,2),ad(n.JUMP,0,1),abc(n.NOP), // 9->11
   variant==="no length condition"?ad(n.LOADN,4,4):abc(n.LENGTH,4,1),
   ad(n.JUMPIFLE,4,5),2,ad(n.JUMP,0,-8),abc(n.NOP), // 12->18, 14->7
   abc(n.ADDK,2,2,variant==="other increment"?1:0),
   variant==="polling adapter"?encodeE(n.JUMPX,-10):ad(n.JUMP,0,-10), // 17->8
   abc(n.RETURN,2,2),
  ]}));
  const input=module.prototypes[module.mainProtoId]!;
  const result=splitLoopEntryGuards(input);
  const choice=result.instructions.find(i=>i.pc===1);
  if(variant!=="same canonical body"){
   expect(choice).toMatchObject({opcode:n.JUMPIF,jumpTarget:16});return;
  }
  expect(choice).toMatchObject({opcode:n.JUMP,jumpTarget:7});
  expect(result.instructions.find(i=>i.pc===14)).toMatchObject({opcode:n.JUMP,jumpTarget:7});
  expect([...result.code.slice(2)]).toEqual([...input.code.slice(2)]);
 });
