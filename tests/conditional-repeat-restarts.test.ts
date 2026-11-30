import { expect, it } from "vitest";
import { createHash } from "node:crypto";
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

it.each([false, true])("compares both destinations of the numeric exit tests (distinct=%s)", distinct => {
  const input = proto({
    numParams: 2, maxStackSize: 5,
    instructions: [
      ad(Opcode.LOADN, 2, 3), ad(Opcode.LOADN, 3, 1), ad(Opcode.LOADN, 4, 1),
      ad(Opcode.FORNPREP, 2, 3), ad(Opcode.JUMPIF, 1, 2), ad(Opcode.FORNLOOP, 2, -2),
      ad(Opcode.JUMP, 0, 2),
      // First test follows a zero-trip loop or a break. Second follows exhaustion.
      ad(Opcode.JUMPIF, 0, 3), ad(Opcode.JUMP, 0, 3),
      ad(Opcode.JUMPIF, 0, distinct ? 3 : 1), ad(Opcode.JUMP, 0, 1),
      abc(Opcode.RETURN, 0, 2, 0), abc(Opcode.RETURN, 1, 2, 0), abc(Opcode.RETURN, 4, 2, 0),
    ],
  });
  const exits = normalized(input).filter(i => i.opcode === Opcode.JUMPIF && i.a === 0);
  expect(exits).toHaveLength(distinct ? 2 : 1);
});

const fixtures = new URL("./fixtures/conditional-repeat-restarts/", import.meta.url);
const samples = readFileSync(new URL("SHA256SUMS", fixtures), "utf8").trimEnd().split("\n").map(line => {
  const [hash, file] = line.split("  ");
  return { file: file!, hash };
});

it.each(samples)("recovers the divisor for-loop inside the repeat in $file", ({ file, hash }) => {
  const bytes = readFileSync(new URL(file, fixtures));
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(hash);
  const result = decompile(bytes);
  if (!result.ok) throw new Error(result.error);
  const functionBody = result.ast.body.statements.filter(s => s.kind === "function-decl")
    .flatMap(fn => fn.body.statements);
  const divisorLoops = functionBody.filter(s => s.kind === "repeat").flatMap(loop => loop.body.statements)
    .filter(s => s.kind === "numeric-for");
  expect(divisorLoops).toHaveLength(1);
  expect(divisorLoops[0]!.start).toMatchObject({ kind: "literal", value: 2 });
  const breaks = divisorLoops[0]!.body.statements.filter(s => s.kind === "if")
    .flatMap(s => s.consequent.statements).filter(s => s.kind === "break");
  expect(breaks).toHaveLength(1);
});
