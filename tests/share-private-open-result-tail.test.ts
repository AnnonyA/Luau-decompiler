import { expect, it } from "vitest";
import { sharePrivateOpenResultTail } from "../src/decode/SharePrivateOpenResultTail.js";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";
import { nativeChildOutput } from "./native-child-output.ts";

function allocate(variant:"fresh"|"prefilled"|"observed"|"external") {
  return proto({numParams:4,maxStackSize:8,instructions:[
    ...(variant==="external"?[abc(Opcode.MOVE,4,2),abc(Opcode.NOP,0)]:[abc(Opcode.NEWTABLE,4),1]),
    variant==="prefilled"?abc(Opcode.SETTABLEN,2,4,0):
      variant==="observed"?abc(Opcode.GETTABLEN,7,4,0):abc(Opcode.NOP,0),
    abc(Opcode.MOVE,5,1),
    ad(Opcode.JUMPIFNOT,0,5), // 4 -> 10
    abc(Opcode.MOVE,6,2),
    abc(Opcode.CALL,5,2,0), abc(Opcode.SETLIST,4,5,0), 1,
    ad(Opcode.JUMP,0,4), // 9 -> 14
    abc(Opcode.MOVE,6,3),
    abc(Opcode.CALL,5,2,0), abc(Opcode.SETLIST,4,5,0), 1,
    abc(Opcode.MOVE,0,4), abc(Opcode.RETURN,0,2),
  ]});
}

it.each(["fresh","prefilled","observed","external"] as const)(
  "joins only the open result tail of an unobserved fresh table (%s)",variant=>{
    const child=allocate(variant),raw=decode(child).module.prototypes[0]!;
    const result=sharePrivateOpenResultTail(raw);
    expect(result===raw).toBe(variant!=="fresh");
    if(variant!=="fresh")return;
    expect(result.instructions.find(i=>i.pc===6)?.jumpTarget).toBe(11);
    const out=nativeChildOutput(child,`
local function produce(value) print(value); return value, nil, value * 2 end
for _,choice in {false,true} do
  local t=run(choice,produce,7,9)
  print(t[1],t[2],t[3],t[4])
end`);
    if(out!==undefined)expect(out).toBe("9\n9\tnil\t18\tnil\n7\n7\tnil\t14\tnil\n");
  }
);
