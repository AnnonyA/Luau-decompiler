import { expect, it } from "vitest";
import { shareGuardedListAllocations } from "../src/decode/ShareGuardedListAllocations.js";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";
import { nativeChildOutput } from "./native-child-output.ts";

function fixture(variant:"same"|"different guard"|"different size"|"poll", split = false, gap = false) {
  return proto({numParams:3,maxStackSize:7,constants:[{kind:"number",value:17}],instructions:[
    ad(Opcode.JUMPIF,0,7), // 0 -> 8
    abc(Opcode.NEWTABLE,3), split?3:2,
    abc(Opcode.MOVE,4,1), ad(Opcode.JUMPIFNOT,4,10), // 4 -> 15
    ad(Opcode.JUMP,0,8), abc(Opcode.NOP,0), abc(Opcode.NOP,0), // 5 -> 14
    abc(Opcode.NEWTABLE,3), variant==="different size"?(split?4:3):(split?3:2),
    abc(Opcode.MOVE,4,1), ad(variant==="different guard"?Opcode.JUMPIF:Opcode.JUMPIFNOT,4,3),
    ad(variant==="poll"?Opcode.JUMPBACK:Opcode.JUMP,0,1), abc(Opcode.NOP,0), // 12 -> 14
    abc(Opcode.MOVE,4,1),
    ad(Opcode.LOADK,4,0), abc(Opcode.SETLIST,3,4,2), 1,
    ...(split?[ad(Opcode.LOADN,4,19),abc(Opcode.SETLIST,3,4,2),gap?3:2]:[]),
    abc(Opcode.MOVE,4,2), abc(Opcode.CALL,4,1,0), abc(Opcode.SETLIST,3,4,0), split?3:2,
    abc(Opcode.RETURN,3,2),
  ]});
}

it.each(["same","different guard","different size","poll"] as const)(
  "shares exact guarded list allocations without erasing a distinct path (%s)",variant=>{
    const child=fixture(variant),raw=decode(child).module.prototypes[0]!;
    const shared=shareGuardedListAllocations(raw);
    expect(shared===raw).toBe(variant!=="same");
    if(variant!=="same")return;
    expect(shared.instructions.find(i=>i.pc===8)?.jumpTarget).toBe(1);
    const out=nativeChildOutput(child,`
for _,choice in {false,true} do
  for _,guard in {false,true} do
    local t=run(choice,guard,function() return 7,nil,9 end)
    print(t[1],t[2],t[3],t[4])
  end
end`);
    if(out!==undefined)expect(out).toBe("17\t7\tnil\t9\n".repeat(4));
  }
);

it.each([false,true])("looks for all fixed prefix packets without filling a gap (%s)", gap => {
  const child=fixture("same",true,gap),raw=decode(child).module.prototypes[0]!;
  const shared=shareGuardedListAllocations(raw);
  expect(shared===raw).toBe(gap);
  if(gap)return;
  const out=nativeChildOutput(child,`
for _,choice in {false,true} do
  for _,guard in {false,true} do
    local t=run(choice,guard,function() return 7,nil,9 end)
    print(t[1],t[2],t[3],t[4],t[5])
  end
end`);
  if(out!==undefined)expect(out).toBe("17\t19\t7\tnil\t9\n".repeat(4));
});
