import { expect, it } from "vitest";
import { nativeChildOutput } from "./native-child-output.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";
import { factorOpenArgumentEntries } from "../src/decode/NormalizeControlFlow.ts";

function sample(openArguments: boolean) {
  return proto({ numParams: 5, maxStackSize: 10, instructions: [
    abc(Opcode.MOVE, 5, 2),                // consumer
    abc(Opcode.MOVE, 6, 1),                // producer
    abc(Opcode.MOVE, 8, 4),                // common second producer argument
    abc(Opcode.LOADNIL, 9),                // nil third producer argument
    ad(Opcode.JUMPIF, 0, 3),               // 4 -> 8
    abc(Opcode.MOVE, 7, 3),                // first route's first argument
    abc(Opcode.CALL, 6, 4, 0),             // producer returns open
    ad(Opcode.JUMP, 0, 2),                 // 7 -> 10
    abc(Opcode.MOVE, 7, 4),                // second route's first argument
    abc(Opcode.CALL, 6, 4, 0),
    abc(Opcode.CALL, 5, openArguments ? 0 : 2, 2), // consumer returns one value
    abc(Opcode.RETURN, 5, 2),
  ] });
}

it.each([true,false])("preserves the consumer's intentional argument arity (open=%s)", open => {
  const fixture = sample(open);
  const decoded = decode(fixture).module.prototypes[0]!;
  const factored = factorOpenArgumentEntries(decoded, false, true);
  if (open) {
    expect(factored.instructions.find(i=>i.pc===6)).toMatchObject({opcode: Opcode.JUMP, jumpTarget: 9});
    expect([...decoded.code].flatMap((word, pc)=>word === factored.code[pc] ? [] : [pc])).toEqual([6]);
  } else expect(factored).toBe(decoded);
  const out = nativeChildOutput(fixture, `
    local function produce(...)
      print("producer", select("#", ...), ...)
      local first, second = ...
      return first, nil, second
    end
    local function consume(...)
      print("consumer", select("#", ...), ...)
      return "one", "discard"
    end
    for _, flag in {false,true} do
      local ret = table.pack(run(flag,produce,consume,"left","right"))
      print("returned",ret.n,ret[1])
    end
  `);
  if (out === undefined) return;
  expect(out).toBe(
    "producer\t3\tleft\tright\tnil\n" +
    (open ? "consumer\t3\tleft\tnil\tright\n" : "consumer\t1\tleft\n") + "returned\t1\tone\n" +
    "producer\t3\tright\tright\tnil\n" +
    (open ? "consumer\t3\tright\tnil\tright\n" : "consumer\t1\tright\n") + "returned\t1\tone\n");
});
