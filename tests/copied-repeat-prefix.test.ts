import { expect, it } from "vitest";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { computeDominators } from "../src/cfg/Dominators.ts";
import { findNaturalLoops, followPureJumps } from "../src/cfg/NaturalLoops.ts";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto, sourceOf } from "./helpers.ts";

function fixture(variedCopy = false, debug = false, alreadyReducible = false) {
  return proto({
    maxStackSize: 6,
    isVararg: true,
    constants: [
      {kind: "number", value: 2}, {kind: "number", value: 1},
      {kind: "string", value: "step"}, {kind: "string", value: "print"},
    ],
    locals: debug ? [{name: "counter", register: 0, startPc: 4, endPc: 29}] : [],
    instructions: [
      ad(Opcode.PREPVARARGS, 0, 0), abc(Opcode.GETGLOBAL, 1, 0, 0), 2, ad(Opcode.LOADN, 0, 0),
      // First iteration prefix, entering either parity arm.
      abc(Opcode.ADD, 0, 0, 1), abc(Opcode.MODK, 2, 0, 0), ad(Opcode.JUMPXEQKN, 2, 3), 1,
      abc(Opcode.LOADB, 3, 0, 0), ad(Opcode.JUMP, 0, 1),
      abc(Opcode.LOADB, 3, 1, 0),
      // Until: total >= 9 or (not odd and total > 6).
      ad(Opcode.LOADN, 2, 9), ad(Opcode.JUMPIFLE, 2, 16), 0,
      ad(Opcode.JUMPIF, 3, alreadyReducible ? -11 : 9),
      ad(Opcode.LOADN, 2, 6), ad(Opcode.JUMPIFLT, 2, 12), 0,
      ad(Opcode.JUMPBACK, 0, alreadyReducible ? -15 : 0),
      // Two bytecode copies of the ADD/MOD/compare prefix, for the separate backedges.
      abc(Opcode.ADD, 0, 0, 1), abc(Opcode.MODK, 2, 0, 0), ad(Opcode.JUMPXEQKN, 2, -12), 1,
      ad(Opcode.JUMP, 0, -16),
      abc(variedCopy ? Opcode.SUB : Opcode.ADD, 0, 0, 1), abc(Opcode.MODK, 2, 0, 0),
      ad(Opcode.JUMPXEQKN, 2, -17), 1, ad(Opcode.JUMP, 0, -21),
      abc(Opcode.GETGLOBAL, 4, 0, 0), 3, abc(Opcode.MOVE, 5, 0, 0),
      abc(Opcode.CALL, 4, 2, 1), abc(Opcode.RETURN, 0, 1, 0),
    ],
  });
}

it("recognizes a peeled repeat prefix that had split the entries of its cycle", () => {
  const input = fixture();
  const original = decode(input).module;
  const normalized = normalizeControlFlow(original).prototypes[0]!;
  const graph = buildControlFlowGraph(normalized);
  const loops = findNaturalLoops(graph, computeDominators(graph));
  expect(loops).toHaveLength(1);
  expect(loops[0]?.backEdges).toHaveLength(2);
  expect(normalized.instructions.filter(insn => insn.opcode === Opcode.ADD)).toHaveLength(1);
  const backedge = normalized.instructions.find(insn => insn.opcode === Opcode.JUMPBACK)!;
  expect(followPureJumps(graph, graph.blockOfPc.get(backedge.jumpTarget!)!)).toBe(loops[0]!.header);
  const source = sourceOf(input);
  expect(source).toMatch(/while true do|\brepeat\b/);
  expect(source).toContain("continue");
});

it.each([[true, false], [false, true]] as const)(
  "retains differing arithmetic or trusted lexical ranges (variation=%s, debug=%s)",
  (variedCopy, debug) => {
    const original = decode(fixture(variedCopy, debug)).module;
    const normalized = normalizeControlFlow(original).prototypes[0]!;
    expect(normalized.instructions.some(insn => (insn.originalPc ?? insn.pc) === 19 && insn.opcode === Opcode.ADD)).toBe(true);
    expect(normalized.instructions.some(insn => (insn.originalPc ?? insn.pc) === 24 &&
      insn.opcode === (variedCopy ? Opcode.SUB : Opcode.ADD))).toBe(true);
  },
);

it("keeps the final repeat test off the backedge that bypasses it", () => {
  const input = fixture(false, false, true);
  const normalized = normalizeControlFlow(decode(input).module).prototypes[0]!;
  const graph = buildControlFlowGraph(normalized);
  const dom = computeDominators(graph);
  const loop = findNaturalLoops(graph, dom)[0]!;
  expect(loop.kind).toBe("repeat");
  const test = loop.testBlock ?? loop.latch;
  expect(loop.backEdges.some(({from}) => !dom.dominates(test, from))).toBe(true);
  expect(sourceOf(input)).toMatch(/continue[\s\S]+until false/);
});

it("refuses a cycle with an independent outside entry into an arm", () => {
  const input = fixture();
  input.constants!.push({kind: "string", value: "bypass"});
  input.instructions.splice(4, 0, abc(Opcode.GETGLOBAL, 4, 0, 0), 4, ad(Opcode.JUMPIF, 4, 6));
  const normalized = normalizeControlFlow(decode(input).module).prototypes[0]!;
  expect(normalized.instructions.filter(insn => insn.opcode === Opcode.ADD)).toHaveLength(3);
});

function singleCopy(varied: boolean) {
  return proto({
    maxStackSize: 4,
    numParams: 1,
    constants: [{kind: "number", value: 1}, {kind: "number", value: 2}, {kind: "number", value: 3}],
    instructions: [
      ad(Opcode.LOADN, 1, 0), abc(Opcode.NEWTABLE, 2, 0, 0), 0,
      abc(Opcode.ADDK, 1, 1, 0), ad(Opcode.JUMPXEQKN, 1, 4), 1,
      abc(Opcode.LENGTH, 3, 2, 0), abc(Opcode.ADDK, 3, 3, 0), abc(Opcode.SETTABLE, 1, 2, 3),
      ad(Opcode.JUMPIFLE, 0, 6), 1, ad(Opcode.JUMPBACK, 0, 0),
      abc(Opcode.ADDK, 1, 1, 0), ad(Opcode.JUMPXEQKN, 1, -5), varied ? 2 : 1,
      ad(Opcode.JUMP, 0, -10), abc(Opcode.RETURN, 2, 2, 0),
    ],
  });
}

it("restores a single copied restart prefix before shared continue and body arms", () => {
  const after = normalizeControlFlow(decode(singleCopy(false)).module).prototypes[0]!;
  const graph = buildControlFlowGraph(after);
  expect(findNaturalLoops(graph, computeDominators(graph))).toHaveLength(1);
  expect(after.instructions.filter(insn => insn.opcode === Opcode.ADDK && insn.a === 1)).toHaveLength(1);
});

it("keeps a single restart copy whose continue predicate differs", () => {
  const after = normalizeControlFlow(decode(singleCopy(true)).module).prototypes[0]!;
  expect(after.instructions.filter(insn => insn.opcode === Opcode.ADDK && insn.a === 1)).toHaveLength(2);
});
