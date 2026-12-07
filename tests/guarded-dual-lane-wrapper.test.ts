import { expect, it } from "vitest";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { computeDominators } from "../src/cfg/Dominators.ts";
import { findNaturalLoops } from "../src/cfg/NaturalLoops.ts";
import { linkDualLaneNumericPrep } from "../src/decode/DualLaneNumericPrep.ts";
import { guardedNumericFallback, normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";
import { nativeChildOutput } from "./native-child-output.ts";

function sample(openStep = false) {
  const words: number[] = [], labels = new Map<string, number>();
  const edges: [number, Opcode, number, string][] = [];
  const label = (s: string) => labels.set(s, words.length);
  const branch = (op: Opcode, reg: number, target: string) => {
    edges.push([words.length, op, reg, target]); words.push(0);
  };
  const callback = (parameter: number, value: number, count = 1) => {
    words.push(abc(Opcode.MOVE, 12, parameter), abc(Opcode.MOVE, 13, value), abc(Opcode.CALL, 12, 2, count));
  };
  // (outer limit, first-trip selector, cold, hot, inner)
  words.push(abc(Opcode.MOVE, 5, 0), ad(Opcode.LOADN, 6, 1), ad(Opcode.LOADN, 7, 1));
  branch(Opcode.FORNPREP, 5, "skipped");
  branch(Opcode.JUMPIF, 1, "hot");
  callback(2, 7);
  branch(Opcode.JUMP, 0, "inner prep");
  label("hot");
  callback(3, 7);
  label("inner prep");
  words.push(ad(Opcode.LOADN, 8, 2), ad(Opcode.LOADN, 9, 1), ad(Opcode.LOADN, 10, 1));
  branch(Opcode.FORNPREP, 8, "inner done");
  label("inner");
  callback(4, 10);
  branch(Opcode.FORNLOOP, 8, "inner");
  label("inner done");
  if (openStep) callback(3, 7, 0);
  branch(Opcode.FORNLOOP, 5, "hot");
  words.push(ad(Opcode.LOADN, 12, 1), abc(Opcode.LOADNIL, 13), abc(Opcode.RETURN, 12, 3));
  label("skipped");
  words.push(ad(Opcode.LOADN, 12, 0), abc(Opcode.LOADNIL, 13), abc(Opcode.RETURN, 12, 3));
  for (const [pc, op, reg, target] of edges) words[pc] = ad(op, reg, labels.get(target)! - pc - 1);
  return proto({numParams: 5, maxStackSize: 14, instructions: words});
}

it("links a split first trip next to a genuine nested numeric loop", () => {
  const input = decode(sample()).module.prototypes[0]!;
  const linked = linkDualLaneNumericPrep(input, true);
  expect(linked).not.toBe(input);
  const cfg = buildControlFlowGraph(linked);
  const loops = findNaturalLoops(cfg, computeDominators(cfg)).filter(loop => loop.kind === "numeric-for");
  expect(loops).toHaveLength(2);
  expect(loops.some(outer => loops.some(inner => outer !== inner &&
    inner.blocks.every(id => outer.blocks.includes(id))))).toBe(true);
  for (const op of input.instructions.filter(op=>op.opcode===Opcode.CALL)) {
    expect(linked.instructions.find(i=>i.originalPc===op.pc)?.rawWord).toBe(op.rawWord);
  }
  const stdout = nativeChildOutput(sample(), `
    local function cold(i) print("first",i) end
    local function hot(i) print("later",i) end
    local function inner(i) print("inner",i) end
    local function observe(...) print("return",select("#",...),...) end
    observe(run(0,false,cold,hot,inner))
    observe(run(2,false,cold,hot,inner))
    observe(run(1,true,cold,hot,inner))
  `);
  if (stdout !== undefined) expect(stdout).toBe(
    "return\t2\t0\tnil\nfirst\t1\ninner\t1\ninner\t2\nlater\t2\ninner\t1\ninner\t2\nreturn\t2\t1\tnil\n"+
    "later\t1\ninner\t1\ninner\t2\nreturn\t2\t1\tnil\n");
});

it("retains an open native step without storing a synthetic first-trip flag there", () => {
  const input = decode(sample(true)).module.prototypes[0]!;
  expect(linkDualLaneNumericPrep(input, true)).toBe(input);
});

it("keeps the unlinked prototype available for retry, not as the primary reconstruction", () => {
  const input = decode(sample()).module;
  const linked = normalizeControlFlow(input);
  const old = guardedNumericFallback(linked);
  expect(old).toBeDefined();
  expect(guardedNumericFallback(old!)).toBeUndefined();
  expect(old!.prototypes[0]!.maxStackSize + 1).toBe(linked.prototypes[0]!.maxStackSize);
  expect(old!.prototypes[0]!.instructions.filter(i=>i.opcode===Opcode.FORNPREP)).toHaveLength(2);
  const ordinary = normalizeControlFlow(decode(proto({instructions:[abc(Opcode.RETURN,0,1)]})).module);
  expect(guardedNumericFallback(ordinary)).toBeUndefined();
});
