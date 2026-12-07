import { expect, it } from "vitest";
import { shareEquivalentNumericEntry } from "../src/decode/ShareEquivalentNumericEntry.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";
import { nativeChildOutput } from "./native-child-output.ts";

function sample(swapped = false) {
  return proto({numParams: 4, maxStackSize: 10, instructions: [
    abc(Opcode.MOVE, 4, 2),          // limit
    ad(Opcode.LOADN, 5, 1),          // step
    ad(Opcode.LOADN, 6, 1),          // index
    abc(Opcode.NEWTABLE, 9), 0,      // result
    ad(Opcode.FORNPREP, 4, 7),      // skip to 13
    ad(Opcode.JUMPIFNOT, 0, 2),     // choose cold or hot ADD
    abc(Opcode.ADD, 7, 3, 6),
    ad(Opcode.JUMP, 0, 1),          // join at 10
    abc(Opcode.ADD, 7, swapped ? 6 : 3, swapped ? 3 : 6),
    abc(Opcode.GETTABLE, 8, 1, 7),
    abc(Opcode.SETTABLE, 8, 9, 6),
    ad(Opcode.FORNLOOP, 4, -4),     // next trip goes to 9
    abc(Opcode.RETURN, 9, 2),
  ] });
}

it("shares only identical ADD packets and preserves each index effect", () => {
  const input = decode(sample()).module.prototypes[0]!;
  const output = shareEquivalentNumericEntry(input);
  expect(output.instructions.find(i=>i.pc===6)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:9});
  expect([...input.code].flatMap((word, pc)=>word===output.code[pc]?[]:[pc])).toEqual([6]);
  const stdout = nativeChildOutput(sample(), `
    local marker = {}
    setmetatable(marker, {__add=function(a,b)
      assert(a == marker)
      print("add",b)
      return b+1
    end})
    local source = setmetatable({}, {__index=function(_,k)
      print("read",k)
      return k*10
    end})
    for _,flag in {false,true} do
      print("pair", table.concat(run(flag, source, 2, marker), ","))
      print("empty", #run(flag, source, 0, marker))
    end
  `);
  if (stdout !== undefined) expect(stdout).toBe(
    "add\t1\nread\t2\nadd\t2\nread\t3\npair\t20,30\nempty\t0\n".repeat(2));
});

it("keeps a different ordered ADD, since an operand can have a metamethod", () => {
  const input = decode(sample(true)).module.prototypes[0]!;
  expect(shareEquivalentNumericEntry(input)).toBe(input);
});
