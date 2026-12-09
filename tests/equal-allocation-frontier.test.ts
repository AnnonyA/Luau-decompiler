import { expect, it } from "vitest";
import { shareTypedNumericFrontiers } from "../src/decode/ShareTypedNumericFrontiers.ts";
import { abc, ad, decode, Opcode as O, proto } from "./helpers.ts";
import { nativeChildOutput } from "./native-child-output.ts";

function sample(different = false) {
  const words: number[] = [], labels = new Map<string, number>();
  const edges: [number, O, number, string][] = [];
  const label = (s: string) => labels.set(s, words.length);
  const j = (op: O, a: number, to: string) => { edges.push([words.length,op,a,to]); words.push(0); };
  // (first-trip selector, result array, numeric limit)
  words.push(abc(O.MOVE,3,2),ad(O.LOADN,4,1),ad(O.LOADN,5,1),abc(O.LOADB,8,1));
  j(O.FORNPREP,3,"second");
  const guard = words.length;
  j(O.JUMPIF,0,"hot");
  words.push(abc(O.NEWTABLE,6,0),0);
  if (different) words.push(abc(O.SETTABLEN,8,6,0));
  j(O.JUMP,0,"store");
  label("hot");
  words.push(abc(O.NEWTABLE,6,0),0);
  label("store");
  words.push(abc(O.SETTABLE,6,1,5));
  j(O.FORNLOOP,3,"hot");
  label("second");
  words.push(ad(O.LOADN,3,2),ad(O.LOADN,4,1),ad(O.LOADN,5,1),ad(O.LOADN,7,0));
  j(O.FORNPREP,3,"return");
  label("sum");
  words.push(abc(O.ADD,7,7,5));
  j(O.FORNLOOP,3,"sum");
  label("return");
  words.push(abc(O.RETURN,7,2,0));
  for (const [pc,op,a,to] of edges) words[pc]=ad(op,a,labels.get(to)!-pc-1);
  return {chunk:proto({numParams:3,maxStackSize:9,instructions:words}),guard,hot:labels.get("hot")!};
}

it("shares equal private allocations, not a different loop on the same register window", () => {
  const {chunk,guard,hot}=sample();
  const original=decode(chunk).module.prototypes[0]!;
  const linked=shareTypedNumericFrontiers(original);
  expect(linked.instructions.find(i=>i.pc===guard)).toMatchObject({opcode:O.JUMP,jumpTarget:hot});
  expect([...original.code].flatMap((word,pc)=>word===linked.code[pc]?[]:[pc])).toEqual([guard]);
  const output=nativeChildOutput(chunk,`
    for _, chooseHot in {false,true} do
      local t = {}
      print(run(chooseHot,t,2), #t, t[1] ~= t[2], next(t[1]), next(t[2]))
      local zero = {}
      print(run(chooseHot,zero,0), #zero)
    end
  `);
  if(output!==undefined)expect(output).toBe("3\t2\ttrue\tnil\tnil\n3\t0\n".repeat(2));
});

it("does not discard a store specific to the cold allocation", () => {
  const input=decode(sample(true).chunk).module.prototypes[0]!;
  expect(shareTypedNumericFrontiers(input)).toBe(input);
});
