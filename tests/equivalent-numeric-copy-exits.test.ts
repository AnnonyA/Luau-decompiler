import { expect, it } from "vitest";
import { shareEquivalentNumericEntry } from "../src/decode/ShareEquivalentNumericEntry.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";
import { nativeChildOutput } from "./native-child-output.ts";

function sample(differentZeroStore = false) {
  return proto({numParams: 6, maxStackSize: 10, instructions: [
    abc(Opcode.MOVE, 6, 1),
    ad(Opcode.LOADN, 7, 1),
    ad(Opcode.LOADN, 8, 1),
    ad(Opcode.FORNPREP, 6, 7),         // skip to 11
    ad(Opcode.JUMPIF, 0, 2),           // enter hot 7 or cold 5
    abc(Opcode.MINUS, 9, 2),
    ad(Opcode.JUMP, 0, 1),             // to 8
    abc(Opcode.MINUS, 9, 2),
    ad(Opcode.FORNLOOP, 6, -2),        // advance to 7
    abc(Opcode.SETTABLE, 5, 3, 4),     // normal exhaustion
    ad(Opcode.JUMP, 0, 1),             // to common return
    abc(Opcode.SETTABLE, differentZeroStore ? 1 : 5, 3, 4), // zero trip
    abc(Opcode.RETURN, 3, 2),
  ]});
}

it("joins duplicated numeric entries and preserves the common exit store", () => {
  const bytecode = sample();
  const input = decode(bytecode).module.prototypes[0]!;
  const output = shareEquivalentNumericEntry(input);
  expect(output.instructions.find(i=>i.pc===3)).toMatchObject({opcode:Opcode.FORNPREP,jumpTarget:9});
  expect(output.instructions.find(i=>i.pc===4)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:7});
  expect([...input.code].flatMap((word, pc)=>word===output.code[pc]?[]:[pc])).toEqual([3,4]);
  const stdout=nativeChildOutput(bytecode,`
    local index = setmetatable({}, {__unm=function() print("negate"); return -1 end})
    for _, flag in {false,true} do
      for _, limit in {0,2} do
        local destination = setmetatable({}, {__newindex=function(t,k,v) print("store",k,v); rawset(t,k,v) end})
        local r=run(flag,limit,index,destination,"key","value")
        print("return",r == destination,r.key)
      end
    end
  `);
  if (stdout !== undefined) expect(stdout).toBe(
    ("store\tkey\tvalue\nreturn\ttrue\tvalue\n"+
     "negate\nnegate\nstore\tkey\tvalue\nreturn\ttrue\tvalue\n").repeat(2));
});

it("does not merge zero trips and exhaustion when they store different values", () => {
  const input = decode(sample(true)).module.prototypes[0]!;
  expect(shareEquivalentNumericEntry(input)).toBe(input);
});
