import { expect, it } from "vitest";
import { shareEquivalentRemainderEntries } from "../src/decode/ShareEquivalentRemainderEntries.js";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";
import { nativeChildOutput } from "./native-child-output.ts";

function fixture(variant:"equivalent"|"different operand"|"observed scratch"|"no poll") {
  return proto({numParams:3,maxStackSize:7,constants:[{kind:"number",value:1}],instructions:[
    ad(Opcode.LOADN,3,1), ad(Opcode.LOADN,4,0), ad(Opcode.JUMPIF,0,7), // 2 -> 10
    ad(Opcode.JUMPIFNOTLE,3,15), 1, // 3 -> 19
    abc(Opcode.SUB,5,1,3), abc(Opcode.MOVE,6,5), ad(Opcode.JUMP,0,8), // 7 -> 16
    abc(Opcode.NOP,0), abc(Opcode.NOP,0),
    ad(Opcode.JUMPIFNOTLE,3,8), 1, // 10 -> 19
    abc(Opcode.SUB,6,variant==="different operand"?2:1,3),
    ad(Opcode.JUMP,0,2), // 13 -> 16
    abc(Opcode.NOP,0), abc(Opcode.NOP,0),
    abc(Opcode.ADD,4,4,6), abc(Opcode.ADDK,3,variant==="observed scratch"?5:3,0),
    ad(variant==="no poll"?Opcode.JUMP:Opcode.JUMPBACK,0,-9), // 18 -> 10
    abc(Opcode.RETURN,4,2),
  ]});
}

it.each(["equivalent","different operand","observed scratch","no poll"] as const)(
  "proves an equal polled remainder entry, including its live scratch (%s)",variant=>{
    const child=fixture(variant),raw=decode(child).module.prototypes[0]!;
    const shared=shareEquivalentRemainderEntries(raw);
    expect(shared===raw).toBe(variant!=="equivalent");
    if(variant!=="equivalent")return;
    expect(shared.instructions.find(i=>i.pc===3)?.jumpTarget).toBe(10);
    expect(shared.instructions.find(i=>i.pc===18)?.opcode).toBe(Opcode.JUMPBACK);
    const out=nativeChildOutput(child,`print(run(false,3,8),run(true,3,8),run(false,0,0),run(true,0,0))`);
    if(out!==undefined)expect(out).toBe("3\t3\t0\t0\n");
  }
);
