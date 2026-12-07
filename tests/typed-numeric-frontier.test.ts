import { expect, it } from "vitest";
import { shareTypedNumericFrontiers } from "../src/decode/ShareTypedNumericFrontiers.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";
import { nativeChildOutput } from "./native-child-output.ts";

function sample(negative: "none" | "different index" | "observable scratch" = "none", wide = false) {
  return proto({numParams: wide ? 24 : 4, maxStackSize: wide ? 24 : 12, instructions: [
    abc(Opcode.MOVE, 5, 2),
    ad(Opcode.LOADN, 6, 1),
    ad(Opcode.LOADN, 7, 1),
    ad(Opcode.FORNPREP, 5, 10),        // -> shared exit 14
    ad(Opcode.JUMPIF, 0, 5),           // -> hot 10
    abc(Opcode.MOVE, 11, 3),          // cold retains a private copy
    abc(Opcode.GETTABLE, 9, 1, negative === "different index" ? 2 : 7),
    abc(Opcode.MOVE, 8, 11),
    abc(Opcode.CALL, 8, 2, 2),
    ad(Opcode.JUMP, 0, 3),            // -> latch 13
    abc(Opcode.GETTABLE, 9, 1, 7),
    abc(Opcode.MOVE, 8, 3),
    abc(Opcode.CALL, 8, 2, 2),
    ad(Opcode.FORNLOOP, 5, -4),       // -> hot 10
    ...(wide ? Array.from({length: 12}, (_, n) => [ad(Opcode.JUMPIF, 12 + n, 1), abc(Opcode.NOP)]).flat() : []),
    ...(wide && negative === "observable scratch" ? [ad(Opcode.JUMPIF, 12, 1), abc(Opcode.RETURN, 0, 1)] : []),
    abc(Opcode.RETURN, negative === "observable scratch" ? 11 : 0,
      negative === "observable scratch" ? 2 : 1),
  ]});
}

it("shares equal reads and calls after different temporary copies", () => {
  const bytes = sample(), original = decode(bytes).module.prototypes[0]!;
  const result = shareTypedNumericFrontiers(original);
  expect(result.instructions.find(i=>i.pc===4)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:10});
  expect([...original.code].flatMap((word,pc)=>word===result.code[pc]?[]:[pc])).toEqual([4]);
  const stdout = nativeChildOutput(bytes, `
    local array = setmetatable({}, {__index=function(_, key) print("read", key); return key * 10 end})
    local function apply(value) print("call",value); return value end
    run(false,array,2,apply)
    run(true,array,2,apply)
    run(false,array,0,apply)
  `);
  if (stdout !== undefined) expect(stdout).toBe("read\t1\ncall\t10\nread\t2\ncall\t20\n".repeat(2));
});

it.each(["different index","observable scratch"] as const)("does not discard a %s", reason => {
  const p = decode(sample(reason)).module.prototypes[0]!;
  expect(shareTypedNumericFrontiers(p)).toBe(p);
});


it("merges facts across independent guards without hiding an observable scratch read", () => {
  const privateValue = decode(sample("none", true)).module.prototypes[0]!;
  expect(shareTypedNumericFrontiers(privateValue).instructions.find(i => i.pc === 4))
    .toMatchObject({opcode: Opcode.JUMP, jumpTarget: 10});
  const liveValue = decode(sample("observable scratch", true)).module.prototypes[0]!;
  expect(shareTypedNumericFrontiers(liveValue)).toBe(liveValue);
});

it("preserves prototype identity when the first trip already jumps to the hot entry", () => {
  const bytes = proto({numParams:1,maxStackSize:8,instructions:[
    abc(Opcode.LOADB,1,1),
    ad(Opcode.LOADN,2,3),ad(Opcode.LOADN,3,1),ad(Opcode.LOADN,4,1),
    ad(Opcode.FORNPREP,2,8),ad(Opcode.JUMP,0,4),
    abc(Opcode.MOVE,5,4),abc(Opcode.NOT,1,1),
    ad(Opcode.FORNLOOP,2,1),ad(Opcode.JUMP,0,3),
    ad(Opcode.JUMPIF,1,-5),ad(Opcode.LOADN,5,99),ad(Opcode.JUMP,0,-5),
    abc(Opcode.RETURN,5,2),
  ]});
  const before = decode(bytes).module.prototypes[0]!;
  expect(shareTypedNumericFrontiers(before)).toBe(before);
});
