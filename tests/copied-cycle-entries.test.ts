import {expect,it} from "vitest";
import {shareCopiedCycleComparison,shareCopiedCycleEntryLookup} from "../src/decode/NormalizeControlFlow.js";
import {abc,ad,decode,Opcode,proto,strings} from "./helpers.ts";

it.each(["same lookup","different field","different receiver","poll"] as const)(
  "rejoins the repeated field read, not the effects before it (%s)", variant => {
    const before=decode(proto({numParams:4,maxStackSize:9,constants:strings("entry","other"),
      instructions:[
        ad(Opcode.JUMPIFNOT,0,4),                     // 0 -> 5
        abc(Opcode.MOVE,4,1),                         // 1 original setup
        abc(Opcode.GETTABLEKS,5,variant==="different receiver"?2:4),variant==="different field"?1:0,
        ad(variant==="poll"?Opcode.JUMPBACK:Opcode.JUMP,0,3), // 4 -> 8
        abc(Opcode.MOVE,4,2),                         // 5 distinct setup
        abc(Opcode.GETTABLEKS,5,4),0,                  // 6 owned lookup
        ad(Opcode.JUMPIFNOT,5,2),                     // 8 -> 11
        abc(Opcode.MOVE,4,3),
        ad(Opcode.JUMPBACK,0,-5),                     // 10 -> 6
        abc(Opcode.RETURN,5,2),
      ]})).module.prototypes[0]!;
    const after=shareCopiedCycleEntryLookup(before);
    if(variant!=="same lookup"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===2)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:6});
    expect([...before.code].flatMap((op,pc)=>op===after.code[pc]?[]:[pc])).toEqual([2]);
  });

it.each(["same predicate","different operand","different false edge","poll on false edge"] as const)(
  "rejoins a comparison only if both successor paths match (%s)", variant => {
    const before=decode(proto({numParams:4,maxStackSize:7,instructions:[
      ad(Opcode.JUMPIF,0,3),                         // 0 -> 4
      ad(Opcode.JUMPIFLT,1,5),2,                     // 1 -> 7
      ad(Opcode.JUMP,0,7),                           // 3 -> 11
      ad(Opcode.JUMPIFLT,1,2),variant==="different operand"?3:2, // 4 -> 7
      ad(variant==="poll on false edge"?Opcode.JUMPBACK:Opcode.JUMP,0,variant==="different false edge"?5:4),
      abc(Opcode.MOVE,2,3),
      ad(Opcode.JUMPIFNOT,3,-5),                     // 8 -> 4
      ad(Opcode.JUMPBACK,0,-9),                      // 9 -> 1
      abc(Opcode.RETURN,0,1),                        // dead, not a join
      abc(Opcode.RETURN,2,2),
      abc(Opcode.RETURN,3,2),
    ]})).module.prototypes[0]!;
    const after=shareCopiedCycleComparison(before);
    if(variant!=="same predicate"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===4)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:1});
    expect([...before.code].flatMap((op,pc)=>op===after.code[pc]?[]:[pc])).toEqual([4,5]);
  });
