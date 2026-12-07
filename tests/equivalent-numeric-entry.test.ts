import { expect, it } from "vitest";
import { shareEquivalentNumericEntry } from "../src/decode/ShareEquivalentNumericEntry.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";
import { nativeChildOutput } from "./native-child-output.ts";

function fixture(variant: "same" | "other key" | "other comparison" | "poll") {
  const words: number[] = [], labels = new Map<string, number>();
  const fixups: [number, Opcode, number, string][] = [];
  const mark = (label: string) => labels.set(label, words.length);
  const branch = (op: Opcode, a: number, target: string, aux?: number) => {
    fixups.push([words.length, op, a, target]);
    words.push(0);
    if (aux !== undefined) words.push(aux);
  };
  // (selector, values, limit, effect, cutoff)
  words.push(abc(Opcode.MOVE, 5, 2), ad(Opcode.LOADN, 6, 1), ad(Opcode.LOADN, 7, 1));
  branch(Opcode.FORNPREP, 5, "exit");
  mark("gate");
  branch(Opcode.JUMPIF, 0, "hot");
  words.push(abc(Opcode.GETTABLE, 8, 1, 7), abc(Opcode.LOADNIL, 9));
  branch(Opcode.JUMPIFNOTLE, 7, "observe", 4);
  mark("extra");
  words.push(abc(Opcode.MOVE, 10, 3), abc(Opcode.MOVE, 11, 7), abc(Opcode.CALL, 10, 2, 2), abc(Opcode.MOVE, 9, 10));
  branch(Opcode.JUMP, 0, "observe");
  mark("hot");
  words.push(abc(Opcode.GETTABLE, 8, 1, variant === "other key" ? 2 : 7), abc(Opcode.LOADNIL, 9));
  branch(variant === "other comparison" ? Opcode.JUMPIFNOTLT : Opcode.JUMPIFNOTLE, 7, "observe", 4);
  branch(variant === "poll" ? Opcode.JUMPBACK : Opcode.JUMP, 0, "extra");
  mark("observe");
  words.push(abc(Opcode.MOVE, 10, 3), abc(Opcode.MOVE, 11, 8), abc(Opcode.MOVE, 12, 9), abc(Opcode.CALL, 10, 3, 1));
  branch(Opcode.FORNLOOP, 5, "hot");
  mark("exit");
  words.push(abc(Opcode.MOVE, 5, 2), abc(Opcode.LOADNIL, 6), abc(Opcode.MOVE, 7, 4), abc(Opcode.RETURN, 5, 4));
  for (const [pc, op, a, target] of fixups) words[pc] = ad(op, a, labels.get(target)! - pc - 1);
  return { body: proto({numParams: 5, maxStackSize: 13, instructions: words}), labels };
}

it("keeps the first numeric trip, index effects and fixed return arity", () => {
  const { body, labels } = fixture("same");
  const original = decode(body).module.prototypes[0]!;
  const normalized = shareEquivalentNumericEntry(original);
  expect(normalized.instructions.find(i => i.pc === labels.get("gate")))
    .toMatchObject({opcode: Opcode.JUMP, jumpTarget: labels.get("hot")});
  expect([...original.code].flatMap((word, pc) => word === normalized.code[pc] ? [] : [pc]))
    .toEqual([labels.get("gate")]);
  const stdout = nativeChildOutput(body, `
    for _, flag in {false,true} do
      local values=setmetatable({}, {__index=function(_, i) print("read",i); return 10+i end})
      local function effect(...)
        print("effect", ...)
        return "extra"
      end
      local function observe(...) print("return",select("#",...),...) end
      observe(run(flag,values,3,effect,1))
      observe(run(flag,values,0,effect,1))
    end
  `);
  if (stdout !== undefined) {
    expect(stdout).toBe(("read\t1\neffect\t1\neffect\t11\textra\n"+
      "read\t2\neffect\t12\tnil\nread\t3\neffect\t13\tnil\n"+
      "return\t3\t3\tnil\t1\nreturn\t3\t0\tnil\t1\n").repeat(2));
  }
});

it.each(["other key", "other comparison", "poll"] as const)("does not erase a distinct peeled route (%s)", variant => {
  const { body } = fixture(variant);
  const original = decode(body).module.prototypes[0]!;
  expect(shareEquivalentNumericEntry(original)).toBe(original);
});
