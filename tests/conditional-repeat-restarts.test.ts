import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { decompile } from "../src/decompile.ts";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";

function conditionalRepeat(variation?: "different arm" | "swapped arms" | "different exit") {
  const restartFallthrough = { same: -11, "different exit": -11, "different arm": 1, "swapped arms": -8 };
  return proto({
    numParams: 2, maxStackSize: 5, constants: [{ kind: "number", value: 1 }],
    instructions: [
      abc(Opcode.MOVE, 2, 0, 0),
      // First iteration. The two arms assign different observable results.
      abc(Opcode.ADDK, 2, 2, 0), ad(Opcode.LOADN, 3, 2), ad(Opcode.JUMPIFLT, 3, 4), 2,
      abc(Opcode.MOVE, 4, 1, 0), ad(Opcode.JUMPIFNOT, 4, 4), ad(Opcode.JUMP, 0, 8),
      abc(Opcode.MOVE, 4, 0, 0), ad(Opcode.JUMPIFNOT, 4, 1),
      ad(Opcode.JUMP, 0, variation === "different exit" ? 6 : 5),
      // Restart through the conditional edge. There is no JUMPBACK marker.
      abc(Opcode.ADDK, 2, 2, 0), ad(Opcode.LOADN, 3, 2), ad(Opcode.JUMPIFLT, 3, variation === "swapped arms" ? -9 : -6), 2,
      ad(Opcode.JUMP, 0, restartFallthrough[variation ?? "same"]),
      abc(Opcode.RETURN, 4, 2, 0), abc(Opcode.RETURN, 2, 2, 0),
    ],
  });
}

function normalized(input: ReturnType<typeof conditionalRepeat>) {
  return normalizeControlFlow(decode(input).module).prototypes[0]!.instructions;
}

it("rejoins the two entries of a repeat and the two copies of its until test", () => {
  const instructions = normalized(conditionalRepeat());
  expect(instructions.filter(i => i.opcode === Opcode.ADDK)).toHaveLength(1);
  expect(instructions.filter(i => i.opcode === Opcode.JUMPIFNOT)).toHaveLength(1);
});

it.each(["different arm", "swapped arms"] as const)("retains a restart with %s", variation => {
  const instructions = normalized(conditionalRepeat(variation));
  expect(instructions.filter(i => i.opcode === Opcode.ADDK)).toHaveLength(2);
  expect(instructions.filter(i => i.opcode === Opcode.JUMPIFLT)).toHaveLength(2);
});

it("retains both until tests when their exits return different registers", () => {
  const instructions = normalized(conditionalRepeat("different exit"));
  expect(instructions.filter(i => i.opcode === Opcode.ADDK)).toHaveLength(1);
  expect(instructions.filter(i => i.opcode === Opcode.JUMPIFNOT)).toHaveLength(2);
  expect(instructions.filter(i => i.opcode === Opcode.RETURN).map(i => i.a).sort()).toEqual([2, 4]);
});

it.each(["O0g1+x5", "O2g2+x5"])("recovers the divisor for-loop inside the repeat in the saved %s bytes", profile => {
  const bytes = readFileSync(new URL(`./fixtures/conditional-repeat-restarts/${profile}.luauc`, import.meta.url));
  const result = decompile(bytes);
  if (!result.ok) throw new Error(result.error);
  expect(result.source).toMatch(/\brepeat\b(?:(?!\buntil\b)[\s\S])*?\bfor \w+ = 2,[^\n]+ do\s+if [^\n]+ % \w+ == 0 then\s+\w+ = false\s+break\s+end\s+end\s+until \w+/);
});
