import { expect,it } from "vitest";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc,ad,decode,Opcode as O,proto } from "./helpers.ts";
import { nativeChildOutput } from "./native-child-output.ts";

function sample(distinct = false) {
  return proto({numParams:2,maxStackSize:10,instructions:[
    abc(O.MOVE,3,0),ad(O.LOADN,4,1),ad(O.LOADN,5,1),
    ad(O.FORNPREP,3,9),  // zero entry 13
    abc(O.MOVE,8,1),abc(O.MOVE,9,5),abc(O.CALL,8,2,1),
    ad(O.FORNLOOP,3,-4), // body 4, exhausted entry 8
    abc(O.NEWTABLE,7,0),0,ad(O.LOADN,8,41),
    ad(O.JUMP,0,4),abc(O.NOP), // common suffix 16
    abc(O.NEWTABLE,7,0),0,ad(O.LOADN,8,distinct?73:41),
    abc(O.SETTABLEN,8,7,0),abc(O.RETURN,7,3),
  ]});
}
function entries(input: ReturnType<typeof sample>) {
  const p=normalizeControlFlow(decode(input).module).prototypes[0]!;
  const prep=p.instructions.find(i=>i.opcode===O.FORNPREP)!;
  const step=p.instructions.find(i=>i.opcode===O.FORNLOOP)!;
  return [prep.jumpTarget,step.pc+step.width];
}
it("joins identical empty table prefixes on the zero and exhausted paths", () => {
  const bytes=sample();
  const [zero, exhausted]=entries(bytes);
  expect(zero).toBe(exhausted);
  const out=nativeChildOutput(bytes,`
    for _, n in {0,2} do
      local result=table.pack(run(n,function(i) print("trip",i) end))
      print(result.n,result[1][1],result[2])
    end
  `);
  if(out!==undefined)expect(out).toBe("2\t41\t41\ntrip\t1\ntrip\t2\n2\t41\t41\n");
});
it("preserves a distinct value assigned by the zero-trip exit",()=>{
  const [zero,exhausted]=entries(sample(true));
  expect(zero).not.toBe(exhausted);
});
