import { expect, it } from "vitest";
import { shareKnownNilPollingEntry } from "../src/decode/ShareKnownNilPollingEntry.js";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";
import { nativeChildOutput } from "./native-child-output.ts";

function polling(variant:"nil"|"zero"|"different exit"|"different body") {
  return proto({
    numParams:2, maxStackSize:7,
    constants:[{kind:"number",value:1},{kind:"number",value:2},{kind:"number",value:10}],
    instructions:[
      variant==="zero"?ad(Opcode.LOADN,2,0):abc(Opcode.LOADNIL,2),
      ad(Opcode.LOADN,4,0), ad(Opcode.LOADN,6,0), ad(Opcode.JUMPIF,0,12), // -> 16
      ad(Opcode.JUMPIFNOT,1,18), abc(Opcode.MOVE,3,2), // -> 23 or 6
      abc(Opcode.ADDK,4,4,0), ad(Opcode.LOADN,2,0),
      ad(Opcode.JUMPXEQKN,4,3), 1, // -> 12 or 10
      ad(Opcode.JUMP,0,11), abc(Opcode.NOP,0),
      abc(Opcode.LOADB,1,0,0), ad(Opcode.JUMP,0,8), // -> 22
      abc(Opcode.NOP,0), abc(Opcode.NOP,0),
      ad(Opcode.JUMPIFNOT,1,variant==="different exit"?7:6),
      abc(Opcode.MOVE,3,2), ad(Opcode.JUMPIFNOT,3,variant==="different body"?-12:-13),
      abc(Opcode.ADDK,6,6,2), ad(Opcode.JUMP,0,-15),
      abc(Opcode.NOP,0), ad(Opcode.JUMPBACK,0,-7), // -> 16
      abc(Opcode.RETURN,6,2), abc(Opcode.RETURN,4,2),
    ],
  });
}

it.each(["nil","zero","different exit","different body"] as const)(
  "only joins an equivalent first entry to the polled guard (%s)", variant => {
    const child=polling(variant), raw=decode(child).module.prototypes[0]!;
    const changed=shareKnownNilPollingEntry(raw);
    expect(changed===raw).toBe(variant!=="nil");
    if(variant!=="nil")return;
    expect(changed.instructions.find(i=>i.pc===4)?.jumpTarget).toBe(16);
    expect(changed.instructions.find(i=>i.pc===22)?.opcode).toBe(Opcode.JUMPBACK);
    const result=nativeChildOutput(child,`print(run(false,true),run(true,true),run(false,false),run(true,false))`);
    if(result!==undefined)expect(result).toBe("10\t10\t0\t0\n");
  },
);
