import {expect,it} from "vitest";
import {splitLoopEntryGuards} from "../src/decode/LoopEntryGuards.ts";
import {abc,ad,decode,Opcode,proto} from "./helpers.ts";

it.each(["same prefix","detached suffix","different lookup","different test","extra native poll","open result","open arguments"] as const)(
 "shares mirrored repeat entries only along identical routes to the same condition (%s)",variant=>{
  const n=Opcode;
  const {module}=decode(proto({numParams:2,maxStackSize:7,constants:[{kind:"number",value:1}],instructions:[
   ad(n.LOADN,2,0),ad(n.JUMPIF,0,6), // 1->8
   abc(n.ADDK,2,2,0),abc(n.GETTABLE,3,1,2),ad(n.JUMPXEQKNIL,3,10),0, // 4->15
   ad(variant==="extra native poll"?n.JUMPBACK:n.JUMP,0,6),abc(n.NOP), // 6->13
   abc(n.ADDK,2,2,0),abc(n.GETTABLE,3,1,variant==="different lookup"?0:2),
   ad(n.JUMPXEQKNIL,3,4),variant==="different test"?0x80000000:0, // 10->15
   ad(n.JUMP,0,0), // 12->13
   variant==="open result"?abc(n.CALL,4,2,0):
     variant==="open arguments"?abc(n.CALL,4,0,2):abc(n.MOVE,4,3),
   ad(n.JUMP,0,0), // 14->15
   abc(n.LENGTH,5,1),ad(n.JUMPIFLE,5,variant==="detached suffix"?3:2),2, // 16->19
   ad(n.JUMPBACK,0,-11),abc(n.RETURN,2,2), // 18->8
   ...(variant==="detached suffix"?[ad(n.JUMP,0,-2)]:[]),
  ]}));
  const input=module.prototypes[module.mainProtoId]!;
  const result=splitLoopEntryGuards(input);
  if(variant!=="same prefix"&&variant!=="detached suffix"){expect(result).toBe(input);return;}
  expect(result.instructions.find(i=>i.pc===1)).toMatchObject({opcode:n.JUMP,jumpTarget:8});
  expect(result.instructions.find(i=>i.pc===18)).toMatchObject({opcode:n.JUMPBACK,jumpTarget:8});
  expect([...result.code.slice(2)]).toEqual([...input.code.slice(2)]);
 });

it.each(["same first iteration","first guard false","different body","polling adapter"] as const)(
 "uses the real numeric while header only when the first copied packet matches (%s)",variant=>{
  const n=Opcode;
  const {module}=decode(proto({numParams:1,maxStackSize:7,constants:[{kind:"number",value:1},{kind:"number",value:10}],instructions:[
   ad(n.LOADN,1,variant==="first guard false"?3:0),ad(n.JUMPIFNOT,0,9), // 1->11
   ad(n.LOADN,2,2),abc(n.ADDK,1,1,0),abc(n.MULK,3,1,1),ad(n.LOADN,4,2),
   ad(n.JUMPIFNOTEQ,1,2),4,ad(n.JUMP,0,1), // 6->9, 8->10
   abc(n.SETTABLEN,3,0,0),ad(n.JUMPBACK,0,0), // 10->11
   ad(n.LOADN,2,2),ad(n.JUMPIFNOTLT,1,7),2, // 12->20
   abc(n.ADDK,1,1,0),abc(n.MULK,3,1,variant==="different body"?0:1),ad(n.LOADN,4,2),
   ad(n.JUMPIFNOTEQ,1,-9),4,ad(variant==="polling adapter"?n.JUMPBACK:n.JUMP,0,-10), // 17->9, 19->10
   abc(n.RETURN,1,2),
  ]}));
  const input=module.prototypes[module.mainProtoId]!,result=splitLoopEntryGuards(input);
  const op=result.instructions.find(i=>i.pc===1);
  if(variant!=="same first iteration"){expect(op?.opcode).toBe(n.JUMPIFNOT);return;}
  expect(op).toMatchObject({opcode:n.JUMP,jumpTarget:11});
  expect([...result.code.slice(2)]).toEqual([...input.code.slice(2)]);
 });
