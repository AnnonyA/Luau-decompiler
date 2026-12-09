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

function twoFrontiers(openFirst = false) {
  const words: number[] = [];
  for (let run = 0; run < 2; run++) {
    const write = (hot: boolean, open = false) => words.push(
      abc(Opcode.MOVE, 8, hot ? 3 : 2), abc(Opcode.MOVE, 9, 7),
      abc(Opcode.CALL, 8, 2, open ? 0 : 1),
    );
    words.push(abc(Opcode.MOVE, 5, run), ad(Opcode.LOADN, 6, 1), ad(Opcode.LOADN, 7, 1));
    const prep = words.length;
    words.push(0, 0);
    write(false);
    const join = words.length;
    words.push(ad(Opcode.JUMP, 0, 3));
    const hot = words.length;
    write(true);
    if (openFirst && run === 0) write(true, true);
    const latch = words.length;
    words.push(ad(Opcode.FORNLOOP, 5, hot - latch - 1));
    words[prep] = ad(Opcode.FORNPREP, 5, latch - prep);
    words[prep + 1] = ad(Opcode.JUMPIF, 4, hot - prep - 2);
    if (run === 0) words.push(abc(Opcode.MOVE, 8, 2), ad(Opcode.LOADN, 9, 99), abc(Opcode.CALL, 8, 2, 1));
    expect(join + 1).toBe(hot);
  }
  words.push(abc(Opcode.RETURN, 0, 1));
  return proto({ numParams: 5, maxStackSize: 10, instructions: words });
}

it("proves two ordered frontiers even when they reuse the numeric registers", () => {
  const input = decode(twoFrontiers()).module.prototypes[0]!;
  const linked = linkDualLaneNumericPrep(input, true);
  expect(linked.maxStackSize).toBe(input.maxStackSize + 2);
  const cfg = buildControlFlowGraph(linked);
  expect(findNaturalLoops(cfg, computeDominators(cfg)).filter(loop => loop.kind === "numeric-for")).toHaveLength(2);
  const trace = nativeChildOutput(twoFrontiers(), `
    local function cold(i) print("cold", i) end
    local function hot(i) print("hot", i) end
    run(2, 1, cold, hot, false)
    run(0, 1, cold, hot, true)
  `);
  if (trace !== undefined) expect(trace).toBe("cold\t1\nhot\t2\ncold\t99\ncold\t1\ncold\t99\nhot\t1\n");
});

it("retains the open first frontier while independently linking the closed second one", () => {
  const input = decode(twoFrontiers(true)).module.prototypes[0]!;
  const linked = linkDualLaneNumericPrep(input, true);
  expect(linked.maxStackSize).toBe(input.maxStackSize + 1);
  const firstStep = input.instructions.find(i => i.opcode === Opcode.FORNLOOP)!;
  const firstLink = linked.instructions.find(i => i.originalPc === firstStep.pc)!;
  expect(firstLink.rawWord).toBe(firstStep.rawWord);
});

function copiedStepEntry(different = false, bothMatch = false) {
  const words = [
    abc(Opcode.MOVE, 5, 0), ad(Opcode.LOADN, 6, 1), ad(Opcode.LOADN, 7, 1),
    ad(Opcode.FORNPREP, 5, 11),   // 3 -> 15 (zero trip)
    ad(Opcode.JUMPIF, 1, 2),      // 4 -> 7 (selector's hot copy)
    abc(Opcode.MOVE, 8, bothMatch ? 3 : 2),
    ad(Opcode.JUMP, 0, 4),       // 6 -> 11
    abc(Opcode.MOVE, 8, 3),
    ad(Opcode.JUMP, 0, 2),       // 8 -> 11
    abc(Opcode.MOVE, 8, different ? 4 : 3),
    ad(Opcode.JUMP, 0, 0),       // 10 -> 11
    abc(Opcode.MOVE, 9, 7),
    abc(Opcode.CALL, 8, 2, 1),
    ad(Opcode.FORNLOOP, 5, -5),  // 13 -> 9 (latch's hot copy)
    abc(Opcode.RETURN, 0, 1),
    abc(Opcode.RETURN, 0, 1),
  ];
  return proto({ numParams: 5, maxStackSize: 10, instructions: words });
}

it("recognizes a copied step entry without deleting either packet", () => {
  const original = decode(copiedStepEntry()).module.prototypes[0]!;
  const linked = linkDualLaneNumericPrep(original, true);
  expect(linked.maxStackSize).toBe(original.maxStackSize + 1);
  for (const pc of [5, 7, 9]) {
    expect(linked.instructions.find(i => i.originalPc === pc)?.rawWord).toBe(original.code[pc]);
  }
  const trace = nativeChildOutput(copiedStepEntry(), `
    local function cold(i) print("cold",i) end
    local function hot(i) print("hot",i) end
    run(0, false, cold, hot, nil)
    run(2, false, cold, hot, nil)
    run(2, true, cold, hot, nil)
  `);
  if (trace !== undefined) expect(trace).toBe("cold\t1\nhot\t2\nhot\t1\nhot\t2\n");
});

it("does not equate copied frontiers that read different callbacks", () => {
  const original = decode(copiedStepEntry(true)).module.prototypes[0]!;
  expect(linkDualLaneNumericPrep(original, true)).toBe(original);
});

it("keeps both selector arms when each matches the copied latch packet", () => {
  const bytes = copiedStepEntry(false, true);
  const original = decode(bytes).module.prototypes[0]!;
  const linked = linkDualLaneNumericPrep(original, true);
  expect(linked.maxStackSize).toBe(original.maxStackSize + 1);
  const trace = nativeChildOutput(bytes, `
    local function cold() error("unexpected callback") end
    local function hot(i) print("hot",i) end
    run(0, false, cold, hot, nil)
    run(2, false, cold, hot, nil)
    run(2, true, cold, hot, nil)
  `);
  if (trace !== undefined) expect(trace).toBe("hot\t1\nhot\t2\nhot\t1\nhot\t2\n");
});
