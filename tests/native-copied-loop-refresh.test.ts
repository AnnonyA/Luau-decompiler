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

it.each(["same fields","different member","different fetch"] as const)(
  "shares only the field suffix after an already completed record lookup (%s)", variant=>{
    const before=decode(proto({numParams:4,maxStackSize:7,constants:[
      {kind:"string",value:"flag"},{kind:"string",value:"tag"},{kind:"string",value:"other"},
    ],instructions:[
      abc(Opcode.GETTABLE,4,0,3),                                      // 0
      abc(Opcode.GETTABLEKS,5,4),0,                                    // 1 entry fields
      abc(Opcode.GETTABLEKS,6,4),1,                                    // 3
      ad(Opcode.JUMPIFNOT,5,8),                                        // 5 -> 14
      ad(Opcode.JUMPIFNOT,1,8),                                        // 6 -> 15
      ad(Opcode.JUMPBACK,0,0),                                         // 7 -> 8
      abc(Opcode.GETTABLE,4,0,3),                                      // 8 inner fetch
      abc(Opcode.GETTABLEKS,5,4),0,                                    // 9 identical suffix
      abc(Opcode.GETTABLEKS,6,4),variant==="different member"?2:1,     // 11
      ad(Opcode.JUMP,0,-9),                                            // 13 -> 5
      abc(Opcode.RETURN,6,2),                                          // 14
      abc(Opcode.GETTABLE,4,0,variant==="different fetch"?2:3),         // 15 already done
      ad(Opcode.JUMP,0,-16),                                           // 16 -> 1
    ]})).module.prototypes[0]!;
    const after=shareCopyOfLoopRefresh(before);
    if(variant!=="same fields"){expect(after).toBe(before);return;}
    expect(after.instructions.find(op=>op.pc===16)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:9});
    expect([...before.code].flatMap((word,pc)=>word===after.code[pc]?[]:[pc])).toEqual([16]);
  },
);

it.each(["both members match","different first member","different second member"] as const)(
  "redirects a real poll only when both record members match (%s)", variant=>{
    const fixture=proto({numParams:3,maxStackSize:6,constants:[
      {kind:"string",value:"flag"}, {kind:"string",value:"tag"},
      {kind:"string",value:"position"}, {kind:"number",value:1},
    ],instructions:[
      abc(Opcode.GETTABLE,3,1,2),
      abc(Opcode.GETTABLEKS,4,3),0,
      abc(Opcode.GETTABLEKS,5,3),1,
      ad(Opcode.JUMPIFNOT,4,14),abc(Opcode.NOP),                  // 5 -> 20
      abc(Opcode.ADDK,2,2,3),
      ad(Opcode.JUMPIF,5,3),                                    // 8 -> 12
      abc(Opcode.SETTABLEKS,2,0),2,
      ad(Opcode.JUMPBACK,0,-12),                                 // 11 -> 0
      abc(Opcode.SETTABLEKS,2,0),2,
      abc(Opcode.GETTABLE,3,1,2),
      abc(Opcode.GETTABLEKS,4,3),variant==="different first member"?1:0,
      abc(Opcode.GETTABLEKS,5,3),variant==="different second member"?0:1,
      ad(Opcode.JUMP,0,-15),                                    // 19 -> 5
      abc(Opcode.RETURN,2,2),
    ]});
    const before=decode(fixture).module.prototypes[0]!;
    const after=shareCopyOfLoopRefresh(before);
    if(variant!=="both members match"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===11)).toMatchObject({opcode:Opcode.JUMPBACK,jumpTarget:14});
    expect([...before.code].flatMap((word,pc)=>word===after.code[pc]?[]:[pc])).toEqual([11]);
  });

it.each(["same index","different index"] as const)(
  "retains the poll while redirecting a copied single record lookup (%s)", variant=>{
    const fixture=proto({numParams:3,maxStackSize:5,constants:[
      {kind:"string",value:"position"},{kind:"number",value:1},
    ],instructions:[
      abc(Opcode.GETTABLE,3,1,2),
      ad(Opcode.JUMPXEQKNIL,3,10),0,                         // 1 -> 12
      abc(Opcode.ADDK,2,2,1),
      ad(Opcode.JUMPIF,3,3),                                // 4 -> 8
      abc(Opcode.SETTABLEKS,2,0),0,
      ad(Opcode.JUMPBACK,0,-8),                             // 7 -> 0
      abc(Opcode.SETTABLEKS,2,0),0,
      abc(Opcode.GETTABLE,3,1,variant==="different index"?4:2),
      ad(Opcode.JUMP,0,-11),                                // 11 -> 1
      abc(Opcode.RETURN,2,2),
    ]});
    const before=decode(fixture).module.prototypes[0]!;
    const after=shareCopyOfLoopRefresh(before);
    if(variant!=="same index"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===7)).toMatchObject({opcode:Opcode.JUMPBACK,jumpTarget:10});
  },
);
