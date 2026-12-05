import {expect,it} from "vitest";
import {shareCopyOfLoopRefresh} from "../src/decode/NormalizeControlFlow.ts";
import {abc,ad,decode,Opcode,proto} from "./helpers.ts";

it.each(["same refresh","different lookup","different move"] as const)(
  "shares a native backedge refresh without moving its state write (%s)", variant => {
    const body = proto({numParams:3,maxStackSize:5,constants:[
      {kind:"string",value:"position"},{kind:"number",value:1},
    ],instructions:[
      abc(Opcode.GETTABLE,3,1,2),                   // outer reload
      abc(Opcode.MOVE,4,2),
      ad(Opcode.JUMPXEQKNIL,3,11),0,                // exit at 14
      abc(Opcode.ADDK,2,2,1),
      ad(Opcode.JUMPIF,3,3),                        // truthy arm -> 9
      abc(Opcode.SETTABLEKS,2,0),0,
      ad(Opcode.JUMPBACK,0,-9),                     // 8 -> 0
      abc(Opcode.SETTABLEKS,2,0),0,
      abc(Opcode.GETTABLE,3,1,variant==="different lookup"?4:2),
      abc(Opcode.MOVE,4,variant==="different move"?3:2),
      ad(Opcode.JUMP,0,-12),                        // 13 -> 2
      abc(Opcode.RETURN,2,2),
    ]});
    const before=decode(body).module.prototypes[0]!;
    const after=shareCopyOfLoopRefresh(before);
    if(variant!=="same refresh"){
      expect(after).toBe(before);
      return;
    }
    expect(before.instructions.find(i=>i.pc===8)?.jumpTarget).toBe(0);
    expect(after.instructions.find(i=>i.pc===8)).toMatchObject({opcode:Opcode.JUMPBACK,jumpTarget:11});
    expect([...before.code].flatMap((op,pc)=>op===after.code[pc]?[]:[pc])).toEqual([8]);
  },
);
