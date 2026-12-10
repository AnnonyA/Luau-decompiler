import {expect,it} from "vitest";
import {splitLoopEntryGuards} from "../src/decode/LoopEntryGuards.ts";
import {abc,ad,decode,Opcode,proto} from "./helpers.ts";

it.each(["same entry","not initially true","different setup","different move","polling bridge","wrong sense"] as const)(
 "requires an initially true primitive while header with identical adapters (%s)", variant=>{
  const n=Opcode;
  const {module}=decode(proto({numParams:1,maxStackSize:5,constants:[{kind:"number",value:1}],instructions:[
   ad(n.LOADN,1,variant==="not initially true"?4:0),
   ad(n.JUMPIFNOT,0,4), // 1 -> header 6
   ad(n.LOADN,2,variant==="different setup"?5:4),abc(n.MOVE,3,variant==="different move"?1:0,0),
   abc(n.ADDK,1,1,0),ad(n.JUMPBACK,0,0), // 5 -> header 6, VM poll unchanged
   ad(n.LOADN,2,4),ad(variant==="wrong sense"?n.JUMPIFLT:n.JUMPIFNOTLT,1,3),2, // 7 -> exit 11
   abc(n.MOVE,3,0,0),ad(variant==="polling bridge"?n.JUMPBACK:n.JUMP,0,-7), // 10 -> body 4
   abc(n.RETURN,1,2,0),
  ]}));
  const input=module.prototypes[module.mainProtoId]!;
  const output=splitLoopEntryGuards(input);
  if(variant!=="same entry"){expect(output).toBe(input);return;}
  expect(output.instructions.find(i=>i.pc===1)).toMatchObject({opcode:n.JUMP,jumpTarget:6});
  expect([...output.code.slice(2)]).toEqual([...input.code.slice(2)]);
 });
