import {expect,it} from "vitest";
import {encodeE} from "../src/decode/Opcode.js";
import {nativeChildOutput} from "./native-child-output.ts";
import {shareCopiedCycleComparison,shareCopiedCycleEntryLookup,shareCopiedSubtractionEntry} from "../src/decode/NormalizeControlFlow.js";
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

function copiedLookupArithmetic(variant:"same"|"different key"|"different literal"|"poll") {
  return proto({numParams:4,maxStackSize:8,constants:[
    {kind:"number",value:11},{kind:"number",value:13},
  ],instructions:[
    ad(Opcode.JUMPIFNOT,0,5), // 0 -> 6
    abc(Opcode.MOVE,4,1),
    abc(Opcode.GETTABLE,5,4,variant==="different key"?0:3),
    ad(Opcode.LOADK,6,variant==="different literal"?1:0), abc(Opcode.MINUS,7,6),
    variant==="poll"?encodeE(Opcode.JUMPX,4):ad(Opcode.JUMP,0,4), // 5 -> 10
    abc(Opcode.MOVE,4,2),
    abc(Opcode.GETTABLE,5,4,3), ad(Opcode.LOADK,6,0), abc(Opcode.MINUS,7,6),
    ad(Opcode.JUMPIFNOT,5,3), // 10 -> 14
    ad(Opcode.LOADN,3,2), ad(Opcode.JUMPBACK,0,-6), // 12 -> 7
    abc(Opcode.NOP,0), abc(Opcode.RETURN,7,2),
  ]});
}

it.each(["same","different key","different literal","poll"] as const)(
  "shares exact lookup and numeric negation before the same cyclic body (%s)",variant=>{
    const child=copiedLookupArithmetic(variant),before=decode(child).module.prototypes[0]!;
    const after=shareCopiedCycleEntryLookup(before,true);
    expect(after===before).toBe(variant!=="same");
    if(variant!=="same")return;
    expect(after.instructions.find(i=>i.pc===2)?.jumpTarget).toBe(7);
    expect(after.instructions.find(i=>i.pc===12)?.opcode).toBe(Opcode.JUMPBACK);
    const out=nativeChildOutput(child,`
for _,selector in {false,true} do
  local log={}
  local function watched(name)
    return setmetatable({}, {__index=function(_,key)
      log[#log+1]=name..key
      return key==1
    end})
  end
  print(run(selector,watched("a"),watched("b"),1),table.concat(log,","))
end`);
    if(out!==undefined)expect(out).toBe("-11\tb1,b2\n-11\ta1,a2\n");
  },
);

it.each(["same", "different operand", "polled latch"] as const)(
  "shares only the identical unpolled subtraction entry (%s)", variant => {
    const before = decode(proto({numParams: 3, maxStackSize: 8, instructions: [
      ad(Opcode.LOADN, 6, 1),
      ad(Opcode.JUMPIFNOT, 0, 4), // pc1 -> pc6
      abc(Opcode.SUB, 4, 2, variant === "different operand" ? 6 : 1),
      abc(Opcode.ADD, 1, 1, 6),
      ad(Opcode.JUMPIFNOTLT, 1, 3), 2, // pc4 -> pc8
      abc(Opcode.SUB, 4, 2, 1),
      ad(variant === "polled latch" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -5),
      abc(Opcode.RETURN, 4, 2),
    ]})).module.prototypes[0]!;
    const after = shareCopiedSubtractionEntry(before);
    if (variant !== "same") { expect(after).toBe(before); return; }
    expect(after.instructions.find(i => i.pc === 2)).toMatchObject({opcode: Opcode.JUMP, jumpTarget: 6});
    expect([...before.code].flatMap((op, pc) => op === after.code[pc] ? [] : [pc])).toEqual([2]);
  },
);
