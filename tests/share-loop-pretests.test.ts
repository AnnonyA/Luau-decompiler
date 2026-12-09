import { expect, it } from "vitest";
import { shareLoopPretests } from "../src/decode/ShareLoopPretests.js";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";
import { nativeChildOutput } from "./native-child-output.ts";

function retry(variant: "same" | "reversed truth" | "different bound" | "poll" | "literal") {
  return proto({numParams:3,maxStackSize:6,
    constants:[{kind:"number",value:1}], instructions:[
      (variant==="literal"?ad(Opcode.LOADN,3,5):abc(Opcode.MOVE,3,2)), ad(Opcode.LOADN,2,1), ad(Opcode.LOADN,4,0),
      ad(Opcode.JUMPIF,0,14), // 3 -> 18 or 4
      ad(Opcode.JUMPIFNOTLE,2,12), variant==="different bound"?4:3, // 4 -> 17 or 6
      abc(Opcode.MOVE,5,1),
      ad(variant==="reversed truth"?Opcode.JUMPIF:Opcode.JUMPIFNOT,5,7), // 7 -> 15 or 8
      ad(variant==="poll"?Opcode.JUMPBACK:Opcode.JUMP,0,5), // 8 -> 14
      ad(Opcode.JUMPIFNOTLE,2,7), 3, // 9 -> 17 or 11
      abc(Opcode.MOVE,5,1), ad(Opcode.JUMPIFNOT,5,2), ad(Opcode.JUMP,0,0), // -> 15 or 14
      abc(Opcode.ADDK,4,4,0),
      abc(Opcode.ADDK,2,2,0), ad(Opcode.JUMPBACK,0,-8), // 16 -> 9
      abc(Opcode.RETURN,4,2),
      ad(Opcode.JUMPIFNOTLE,2,-2), 3, // 18 -> 17 or 20
      ad(Opcode.JUMP,0,-10), // 20 -> 11
    ],
  });
}

it.each(["same","reversed truth","different bound","poll"] as const)(
  "reuses a single cyclic pretest only when both first-trip entries agree (%s)", variant => {
    const child=retry(variant), decoded=decode(child).module.prototypes[0]!;
    const output=shareLoopPretests(decoded);
    expect(output===decoded).toBe(variant!=="same");
    if (variant!=="same")return;
    expect(output.instructions.find(i=>i.pc===4)?.jumpTarget).toBe(9);
    expect(output.instructions.find(i=>i.pc===18)?.jumpTarget).toBe(9);
    const got=nativeChildOutput(child,`
for _,choice in {false,true} do
    print(run(choice,true,5),run(choice,false,5),run(choice,true,0))
end`);
    if (got!==undefined) expect(got).toBe("5\t0\t0\n5\t0\t0\n");
  },
);

it("retains a fixed bound on both copied entries", () => {
  const child=retry("literal");
  const result=nativeChildOutput(child,`print(run(false,true),run(true,true),run(false,false))`);
  if(result!==undefined) expect(result).toBe("5\t5\t0\n");
});

function remainderLoop(changed: boolean) {
  return proto({
    numParams: 2, maxStackSize: 8,
    constants: [{kind:"number",value:1}, {kind:"number",value:2}],
    instructions: [
      ad(Opcode.LOADN,3,1), ad(Opcode.LOADN,4,0), ad(Opcode.JUMPIF,0,17), // 2 -> 20
      ad(Opcode.JUMPIFNOTLE,3,15), 1, // 3 -> 19
      abc(Opcode.SUB,5,1,3), ad(Opcode.LOADK,6,changed?1:0), abc(Opcode.ADD,7,5,6),
      ad(Opcode.JUMP,0,6), // 8 -> 15
      ad(Opcode.JUMPIFNOTLE,3,9), 1, // 9 -> 19
      abc(Opcode.SUB,5,1,3), ad(Opcode.LOADK,6,0), abc(Opcode.ADD,7,5,6),
      ad(Opcode.JUMP,0,0), // 14 -> 15
      abc(Opcode.ADD,4,4,7), abc(Opcode.ADDK,3,3,0), ad(Opcode.JUMPBACK,0,-9), //17 -> 9
      abc(Opcode.NOP,0,0,0), abc(Opcode.RETURN,4,2,0),
      ad(Opcode.JUMPIFNOTLE,3,-2), 1, //20 -> 19
      ad(Opcode.JUMP,0,-12), //22 -> 11
    ],
  });
}

it.each([false,true])("joins equivalent remainder math without folding different operands (%s)", changed => {
  const child=remainderLoop(changed), decoded=decode(child).module.prototypes[0]!;
  const joined=shareLoopPretests(decoded);
  expect(joined===decoded).toBe(changed);
  if(changed)return;
  expect(joined.instructions.find(i=>i.pc===3)?.jumpTarget).toBe(9);
  expect(joined.instructions.find(i=>i.pc===20)?.jumpTarget).toBe(9);
  const result=nativeChildOutput(child,`print(run(false,3),run(true,3),run(false,0),run(true,0))`);
  if(result!==undefined) expect(result).toBe("6\t6\t0\t0\n");
});
