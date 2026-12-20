import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { decompile } from "../src/decompile.ts";
import type { NumericForStatement } from "../src/ast/Ast.ts";
import { encodeE } from "../src/decode/Opcode.ts";
import { abc, ad, CaptureType, decode, Opcode, proto, sourceOf } from "./helpers.ts";

const normalize = (instructions: number[], options: Parameters<typeof proto>[0] extends infer T ? Partial<T> : never = {}) => {
  const original = decode(proto({ ...options, instructions })).module;
  return { original, normalized: normalizeControlFlow(original) };
};

describe("reconstruction control-flow normalization", () => {
  it("uses linear liveness for fixed packets without dropping an unknown arithmetic effect", () => {
    const padding = Array<number>(1100).fill(abc(Opcode.NOP, 0, 0, 0));
    const { normalized } = normalize([...padding,
      ad(Opcode.LOADN, 2, 8), abc(Opcode.MINUS, 3, 2, 0), // both dead, primitive
      abc(Opcode.ADD, 3, 0, 1), // result is dead, but operands may dispatch a metamethod
      abc(Opcode.CALL, 0, 1, 2), abc(Opcode.RETURN, 0, 2, 0),
    ], { maxStackSize: 4, numParams: 2, isVararg: false });
    expect(normalized.prototypes[0]!.instructions.map(i => i.opcode)).toEqual([
      Opcode.ADD, Opcode.CALL, Opcode.RETURN,
    ]);
  });

  it("leaves an open result and fixed prefix to the general solver", () => {
    const padding = Array<number>(1100).fill(abc(Opcode.NOP, 0, 0, 0));
    const { normalized } = normalize([...padding,
      ad(Opcode.LOADN, 0, 8), abc(Opcode.CALL, 1, 1, 0), abc(Opcode.RETURN, 0, 0, 0),
    ], { maxStackSize: 4, numParams: 2, isVararg: false });
    const ops = normalized.prototypes[0]!.instructions;
    expect(ops.map(i => i.opcode)).toEqual([Opcode.LOADN, Opcode.CALL, Opcode.RETURN]);
    expect(ops[1]!.call?.resultCount).toBe("multret");
    expect(ops[2]!.b).toBe(0);
  });

  it("keeps open fixed-prefix slots across dense liveness word boundaries", () => {
    const padding = Array<number>(1100).fill(abc(Opcode.NOP, 0, 0, 0));
    const { normalized } = normalize([...padding,
      ad(Opcode.LOADN, 31, 11), ad(Opcode.LOADN, 32, 22),
      ad(Opcode.LOADN, 63, 33), ad(Opcode.LOADN, 64, 44),
      ad(Opcode.LOADN, 96, 55), // Dead: above the known open pack base.
      abc(Opcode.MOVE, 65, 0, 0), abc(Opcode.CALL, 65, 1, 0),
      abc(Opcode.RETURN, 31, 0, 0),
    ], { maxStackSize: 97, numParams: 1, isVararg: false });
    const ops = normalized.prototypes[0]!.instructions;
    expect(ops.filter(i => i.opcode === Opcode.LOADN).map(i => [i.a, i.d]))
      .toEqual([[31, 11], [32, 22], [63, 33], [64, 44]]);
    expect(ops.at(-2)?.call?.resultCount).toBe("multret");
    expect(ops.at(-1)?.b).toBe(0);
  });

  it("folds a closed small numeric packet but keeps an observable negative zero operation", () => {
    const pad = Array<number>(1100).fill(abc(Opcode.NOP, 0, 0, 0));
    const { original, normalized } = normalize([...pad,
      ad(Opcode.LOADN, 0, 125), ad(Opcode.LOADN, 1, 10), abc(Opcode.MOD, 0, 0, 1),
      ad(Opcode.LOADN, 1, 0), abc(Opcode.MINUS, 1, 1, 0),
      abc(Opcode.RETURN, 0, 3, 0),
    ], { maxStackSize: 2, isVararg: false });
    expect(original.prototypes[0]!.instructions[1102]!.opcode).toBe(Opcode.MOD);
    const ops = normalized.prototypes[0]!.instructions;
    expect(ops.map(i => i.opcode)).toEqual([Opcode.LOADN, Opcode.LOADN, Opcode.MINUS, Opcode.RETURN]);
    expect(ops[0]!.d).toBe(5);
    expect(ops[0]!.originalPc).toBe(1102);
  });

  it.each([Opcode.JUMP, Opcode.JUMPX])("keeps a short-skip landing as a NOP when its jump only reaches the next instruction (%s)", opcode => {
    const { normalized } = normalize([ad(Opcode.LOADN, 2, -3), abc(Opcode.FASTCALL1, 2, 2, 5),
      abc(Opcode.GETGLOBAL, 0, 0, 0), 0, abc(Opcode.GETTABLEKS, 0, 0, 0), 1,
      abc(Opcode.MOVE, 1, 2, 0), abc(Opcode.CALL, 0, 2, 2),
      opcode === Opcode.JUMP ? ad(opcode, 0, 0) : encodeE(opcode, 0), abc(Opcode.RETURN, 0, 2, 0)],
      { constants: [{kind: "string", value: "math"}, {kind: "string", value: "abs"}] });
    const prototype = normalized.prototypes[normalized.mainProtoId]!;
    const landing = prototype.instructions.find(instruction => instruction.originalPc === 8)!;
    expect(landing.opcode).toBe(Opcode.NOP);
    expect(prototype.instructions.find(instruction => instruction.opcode === Opcode.FASTCALL1)?.jumpTarget).toBe(landing.pc);
    expect(buildControlFlowGraph(prototype).blocks).toHaveLength(1);
  });

  it.each([Opcode.JUMP, Opcode.JUMPX])("retains a function return reached through an external loop transfer (%s)", opcode => {
    const child = proto({ maxStackSize: 4, numParams: 1, constants: [{kind: "number", value: 1}], instructions: [
      ad(Opcode.LOADN, 1, 0), ad(Opcode.LOADN, 3, 3), ad(Opcode.JUMPIFNOTLT, 1, 6), 3,
      ad(Opcode.JUMPIF, 0, 2), abc(Opcode.ADDK, 1, 1, 0), ad(Opcode.JUMPBACK, 0, -5), ad(Opcode.LOADN, 2, 75),
      opcode === Opcode.JUMP ? ad(opcode, 0, 2) : encodeE(opcode, 2), abc(Opcode.RETURN, 1, 2, 0),
      abc(Opcode.NOP, 0, 0, 0), abc(Opcode.RETURN, 2, 2, 0),
    ] });
    const source = sourceOf(proto({ children: [child], instructions: [ad(Opcode.NEWCLOSURE, 0, 0), abc(Opcode.RETURN, 0, 2, 0)] }));
    expect(source).toContain("return 75");
    expect(source).not.toContain("break");
  });

  // Both copies are reached according to an unknown parameter. The primary
  // one is also the target of a real interruptible backedge.
  it.each([
    ["same guard", 0, Opcode.JUMPIFNOTLE, false, false, Opcode.JUMP, true],
    ["different length input", 1, Opcode.JUMPIFNOTLE, false, false, Opcode.JUMP, false],
    ["reversed continuations", 0, Opcode.JUMPIFNOTLE, true, false, Opcode.JUMP, false],
    ["different comparator", 0, Opcode.JUMPIFLE, false, false, Opcode.JUMP, false],
    ["an independent path to the comparison", 0, Opcode.JUMPIFNOTLE, false, true, Opcode.JUMP, false],
    ["interruptible adapter", 0, Opcode.JUMPIFNOTLE, false, false, Opcode.JUMPX, false],
  ] as const)("pairs length pretests only with exact semantics: %s", (_label, operand, comparator, reverse, midEntry, adapter, merge) => {
    const { normalized } = normalize([
      ad(Opcode.JUMPIF, 1, midEntry ? 9 : 8), // 0 -> copied guard, or into its comparison
      abc(Opcode.LENGTH, 4, 0, 0),            // 1
      ad(Opcode.JUMPIFNOTLE, 2, 10), 4,     // 2 -> 13 (exit)
      ad(Opcode.JUMPIF, 3, 1),               // 4 -> 6
      ad(Opcode.JUMP, 0, 3),                 // 5 -> 9 (copy)
      ad(Opcode.JUMPBACK, 0, -6),            // 6 -> 1
      abc(Opcode.NOP, 0, 0, 0),              // 7
      abc(Opcode.NOP, 0, 0, 0),              // 8
      abc(Opcode.LENGTH, 4, operand, 0),      // 9
      ad(comparator, 2, reverse ? -7 : 2), 4,// 10 -> 13, or 4
      adapter === Opcode.JUMPX ? encodeE(adapter, -9) : ad(adapter, 0, reverse ? 0 : -9), // 12 -> 4, or 13
      abc(Opcode.RETURN, 4, 2, 0),            // 13
    ], { maxStackSize: 5, numParams: 5 });
    const ops = normalized.prototypes[0]!.instructions;
    expect(ops.some(insn => insn.opcode === Opcode.JUMPBACK && ops.some(
      head => head.pc === insn.jumpTarget && head.originalPc === 1))).toBe(true);
    if (midEntry) {
      expect(ops.some(insn => insn.originalPc === 10 && insn.opcode === comparator)).toBe(true);
    } else {
      expect(ops.filter(i => i.opcode === Opcode.LENGTH).map(i => i.originalPc)).toEqual(merge ? [1] : [1, 9]);
    }
  });

  it.each(["plain adapter", "effect before comparison", "overwrite compared length", "interruptible adapter"])("pairs LENGTH feeding a shared original comparison: %s", kind => {
    const adapter = kind === "interruptible adapter" ? encodeE(Opcode.JUMPX, -11) : ad(Opcode.JUMP, 0, -11);
    const { normalized } = normalize([
      ad(Opcode.JUMPIF, 1, 8),                // 0 -> 9
      abc(Opcode.LENGTH, 4, 0, 0),            // 1
      ad(Opcode.JUMPIFNOTLE, 2, 10), 4,       // 2 -> 13
      ad(Opcode.JUMPIF, 3, 1),                // 4 -> 6
      ad(Opcode.JUMP, 0, 3),                  // 5 -> 9
      ad(Opcode.JUMPBACK, 0, -6),             // 6 -> 1
      abc(Opcode.NOP, 0, 0, 0),               // 7
      abc(Opcode.NOP, 0, 0, 0),               // 8
      abc(Opcode.LENGTH, 4, 0, 0),            // 9
      kind === "effect before comparison" ? abc(Opcode.SETTABLEN, 4, 0, 0) :
        kind === "overwrite compared length" ? ad(Opcode.LOADN, 4, 7) : abc(Opcode.NOP, 0, 0, 0),
      abc(Opcode.NOP, 0, 0, 0),               // 11
      adapter,                               // 12 -> 2
      abc(Opcode.RETURN, 4, 2, 0),            // 13
    ], { maxStackSize: 5, numParams: 5 });
    const ops = normalized.prototypes[0]!.instructions;
    expect(ops.filter(insn => insn.opcode === Opcode.LENGTH).map(i => i.originalPc))
      .toEqual(kind === "plain adapter" ? [1] : [1, 9]);
    if (kind === "effect before comparison") expect(ops.some(i => i.opcode === Opcode.SETTABLEN)).toBe(true);
  });

  it("gives a boolean load with a skip only its taken successor", () => {
    const input = decode(proto({ numParams: 1, instructions: [ad(Opcode.JUMPIF, 0, 1),
      abc(Opcode.LOADB, 1, 0, 1), abc(Opcode.LOADB, 1, 1, 0), abc(Opcode.RETURN, 1, 2, 0)] })).module.prototypes[0]!;
    const cfg = buildControlFlowGraph(input);
    const skipped = cfg.blocks.find(block => block.instructions.at(-1)?.opcode === Opcode.LOADB && block.instructions.at(-1)?.c === 1)!;
    expect(skipped.fallthrough).toBeUndefined();
    expect(skipped.successors).toEqual([cfg.blockOfPc.get(3)]);
  });

  it("uses Luau truthiness, including numeric zero", () => {
    const input = proto({ instructions: [ad(Opcode.LOADN, 0, 0), ad(Opcode.JUMPIF, 0, 2),
      ad(Opcode.LOADN, 0, 99), abc(Opcode.RETURN, 0, 2, 0),
      ad(Opcode.LOADN, 0, 7), abc(Opcode.RETURN, 0, 2, 0)] });
    expect(sourceOf(input)).toBe("return 7\n");
  });

  it("retains unknown self equality and unordered NaN comparisons", () => {
    const unknown = normalize([ad(Opcode.JUMPIFEQ, 0, 3), 0, ad(Opcode.LOADN, 1, 1), abc(Opcode.RETURN, 1, 2, 0),
      ad(Opcode.LOADN, 1, 2), abc(Opcode.RETURN, 1, 2, 0)], { numParams: 1 });
    expect(unknown.normalized.prototypes[0]!.instructions.some(i => i.opcode === Opcode.JUMPIFEQ)).toBe(true);
    const nan = proto({ constants: [{ kind: "number", value: NaN }], instructions: [ad(Opcode.LOADK, 0, 0),
      ad(Opcode.JUMPIFEQ, 0, 3), 0, ad(Opcode.LOADN, 0, 1), abc(Opcode.RETURN, 0, 2, 0),
      ad(Opcode.LOADN, 0, 2), abc(Opcode.RETURN, 0, 2, 0)] });
    expect(sourceOf(nan)).toBe("return 1\n");
  });

  it("forgets facts about open reference captures across a call", () => {
    const child = proto({ numUpvalues: 1, instructions: [ad(Opcode.LOADN, 0, 2), abc(Opcode.SETUPVAL, 0, 0, 0), abc(Opcode.RETURN, 0, 1, 0)] });
    const { normalized } = normalize([ad(Opcode.LOADN, 0, 1), ad(Opcode.NEWCLOSURE, 1, 0), abc(Opcode.CAPTURE, CaptureType.REF, 0, 0),
      abc(Opcode.CALL, 1, 1, 1), ad(Opcode.JUMPXEQKN, 0, 3), 0,
      ad(Opcode.LOADN, 0, 10), abc(Opcode.RETURN, 0, 2, 0), ad(Opcode.LOADN, 0, 20), abc(Opcode.RETURN, 0, 2, 0)],
      { children: [child], constants: [{ kind: "number", value: 1 }] });
    const main = normalized.prototypes[normalized.mainProtoId]!;
    expect(main.instructions.some(i => i.opcode === Opcode.JUMPXEQKN)).toBe(true);
    expect(main.instructions.filter(i => i.opcode === Opcode.CAPTURE).map(i => i.capture)).toEqual([{ type: CaptureType.REF, source: 0 }]);
  });

  it("does not drop a live backward jump because an adjacent dead stub has the same target", () => {
    const { original, normalized } = normalize([ad(Opcode.LOADN, 0, 3), ad(Opcode.JUMP, 0, 2),
      abc(Opcode.SUBK, 0, 0, 0), ad(Opcode.JUMPBACK, 0, 0),
      ad(Opcode.JUMPXEQKN, 0, 3), 1, ad(Opcode.JUMP, 0, -5), ad(Opcode.JUMP, 0, -6), abc(Opcode.RETURN, 0, 2, 0)],
      { constants: [{ kind: "number", value: 1 }, { kind: "number", value: 0 }] });
    expect(original.prototypes[0]!.code.length).toBe(9);
    const main = normalized.prototypes[0]!, cfg = buildControlFlowGraph(main);
    expect(cfg.blocks.filter(block => !block.unreachable && block.successors.length === 0)
      .every(block => block.instructions.at(-1)?.opcode === Opcode.RETURN)).toBe(true);
    expect(main.instructions.some(insn => insn.opcode === Opcode.JUMPBACK)).toBe(true);
    expect(original.prototypes[0]!.instructions[6]!.jumpTarget).toBe(2);
  });

  it("retains unreachable numeric loop markers for a body that always breaks", () => {
    const { normalized } = normalize([ad(Opcode.LOADN, 0, 3), ad(Opcode.LOADN, 1, 1), ad(Opcode.LOADN, 2, 1),
      ad(Opcode.FORNPREP, 0, 3), ad(Opcode.MOVE, 3, 2), ad(Opcode.JUMP, 0, 1),
      ad(Opcode.FORNLOOP, 0, -3), abc(Opcode.RETURN, 3, 2, 0)]);
    expect(normalized.prototypes[0]!.instructions.some(insn => insn.opcode === Opcode.FORNLOOP)).toBe(true);
  });

  it("does not retain a different dead loop merely because its register window is reused", () => {
    const { normalized } = normalize([
      ad(Opcode.LOADN, 0, 3), ad(Opcode.LOADN, 1, 1), ad(Opcode.LOADN, 2, 1),
      ad(Opcode.FORNPREP, 0, 3), abc(Opcode.MOVE, 3, 2, 0), ad(Opcode.JUMP, 0, 1),
      ad(Opcode.FORNLOOP, 0, -3), abc(Opcode.LOADB, 4, 0, 0), ad(Opcode.JUMPIFNOT, 4, 6),
      ad(Opcode.LOADN, 0, 3), ad(Opcode.LOADN, 1, 1), ad(Opcode.LOADN, 2, 1),
      ad(Opcode.FORNPREP, 0, 2), abc(Opcode.ADDK, 3, 3, 0), ad(Opcode.FORNLOOP, 0, -2),
      abc(Opcode.RETURN, 3, 2, 0),
    ], { constants: [{kind: "number", value: 1}] });
    const markers = normalized.prototypes[0]!.instructions.filter(insn => insn.opcode === Opcode.FORNLOOP);
    expect(markers).toHaveLength(1);
    expect(markers[0]!.originalPc).toBe(6);
  });

  it.each(["O0g2-x2", "O2g1-x3"])("keeps the terminal numeric-loop break after shuffled %s layout", profile => {
    const result = decompile(readFileSync(new URL(`./fixtures/control-flow-normalization/shuffled-terminal-loops-${profile}.luauc`, import.meta.url)));
    if (!result.ok) throw new Error(result.error);
    const loops: NumericForStatement[] = [];
    const visit = (node: unknown): void => {
      if (Array.isArray(node)) { node.forEach(visit); return; }
      if (!node || typeof node !== "object") return;
      if ((node as {kind?: string}).kind === "numeric-for") loops.push(node as NumericForStatement);
      Object.values(node).forEach(visit);
    };
    visit(result.ast);
    expect(loops.some(loop => loop.body.statements.at(-1)?.kind === "break")).toBe(true);
  });

  it("preserves CLOSEUPVALS boundaries and scalar return arity across removed no-ops", () => {
    const { original, normalized } = normalize([ad(Opcode.LOADN, 0, 7), abc(Opcode.NOP, 0, 0, 0),
      abc(Opcode.CLOSEUPVALS, 2, 0, 0), ad(Opcode.JUMP, 0, 0), abc(Opcode.RETURN, 0, 2, 0)]);
    const instructions = normalized.prototypes[0]!.instructions;
    expect(instructions.find(i => i.opcode === Opcode.CLOSEUPVALS)?.a).toBe(2);
    expect(instructions.find(i => i.opcode === Opcode.CLOSEUPVALS)?.originalPc).toBe(2);
    expect(instructions.at(-1)?.b).toBe(2);
    expect(original.prototypes[0]!.instructions).toHaveLength(5);
  });

  it("keeps fixed arguments before an open vararg and preserves open results", () => {
    const { normalized } = normalize([abc(Opcode.PREPVARARGS, 1, 0, 0), ad(Opcode.LOADN, 1, 7),
      abc(Opcode.GETVARARGS, 2, 0, 0), abc(Opcode.NOP, 0, 0, 0), ad(Opcode.JUMP, 0, 0),
      abc(Opcode.CALL, 0, 0, 0), abc(Opcode.RETURN, 0, 0, 0)], { numParams: 1, isVararg: true });
    const instructions = normalized.prototypes[0]!.instructions;
    expect(instructions.find(i => i.opcode === Opcode.LOADN)?.d).toBe(7);
    expect(instructions.find(i => i.opcode === Opcode.CALL)?.call).toMatchObject({ argumentCount: "multret", resultCount: "multret" });
    expect(instructions.find(i => i.opcode === Opcode.CALL)?.uses).toEqual([0, 1, 2]);
    expect(instructions.at(-1)?.b).toBe(0);
  });

  it("rebuilds generic-loop variable definitions after moving its preparation", () => {
    const { normalized } = normalize([abc(Opcode.NOP, 0, 0, 0), ad(Opcode.FORGPREP, 0, 1),
      abc(Opcode.RETURN, 3, 3, 0), ad(Opcode.FORGLOOP, 0, -2), 2, abc(Opcode.RETURN, 0, 1, 0)], { numParams: 3 });
    const instructions = normalized.prototypes[0]!.instructions;
    expect(instructions.find(i => i.opcode === Opcode.FORGPREP)?.defs).toEqual([3, 4]);
    expect(instructions.find(i => i.opcode === Opcode.FORGPREP)?.originalPc).toBe(1);
  });

  it("keeps a high register live across fixed and potentially empty call results", () => {
    const child = proto({ maxStackSize: 1, instructions: [abc(Opcode.RETURN, 0, 1, 0)] });
    for (const resultCount of ["multret", 0, 1, 2] as const) {
      const { normalized } = normalize([ad(Opcode.LOADN, 5, 37), ad(Opcode.NEWCLOSURE, 0, 0),
        abc(Opcode.CALL, 0, 1, resultCount === "multret" ? 0 : resultCount + 1), abc(Opcode.RETURN, 5, 2, 0)], { children: [child] });
      const main = normalized.prototypes[normalized.mainProtoId]!;
      expect(main.instructions.find(i => i.opcode === Opcode.LOADN && i.a === 5)?.d).toBe(37);
      expect(main.instructions.find(i => i.opcode === Opcode.CALL)?.call?.resultCount).toBe(resultCount);
    }
  });

  it("does not treat a potentially empty vararg pack as a definite scalar write", () => {
    const { normalized } = normalize([abc(Opcode.PREPVARARGS, 0, 0, 0), ad(Opcode.LOADN, 0, 37),
      abc(Opcode.GETVARARGS, 0, 0, 0), abc(Opcode.RETURN, 0, 2, 0)], { isVararg: true });
    expect(normalized.prototypes[0]!.instructions.find(i => i.opcode === Opcode.LOADN)?.d).toBe(37);
  });

  it("does not make old high scalars live merely because a later producer has an open tail", () => {
    const { normalized } = normalize([abc(Opcode.PREPVARARGS, 1, 0, 0), ad(Opcode.LOADN, 5, 37), ad(Opcode.LOADN, 1, 7),
      abc(Opcode.GETVARARGS, 2, 0, 0), abc(Opcode.NOP, 0, 0, 0), ad(Opcode.JUMP, 0, 0),
      abc(Opcode.CALL, 0, 0, 1), abc(Opcode.RETURN, 0, 1, 0)], { numParams: 1, isVararg: true });
    const instructions = normalized.prototypes[0]!.instructions;
    expect(instructions.some(i => i.opcode === Opcode.LOADN && i.a === 5)).toBe(false);
    expect(instructions.find(i => i.opcode === Opcode.LOADN && i.a === 1)?.d).toBe(7);
  });

  it("keeps a scalar written into an existing dynamic result tail", () => {
    const { normalized } = normalize([abc(Opcode.PREPVARARGS, 0, 0, 0), abc(Opcode.GETVARARGS, 2, 0, 0),
      ad(Opcode.LOADN, 5, 37), abc(Opcode.RETURN, 2, 0, 0)], { isVararg: true });
    expect(normalized.prototypes[0]!.instructions.find(i => i.opcode === Opcode.LOADN)?.d).toBe(37);
  });

  it("forgets an open tail when a fixed call resets the frame top", () => {
    const { normalized } = normalize([abc(Opcode.PREPVARARGS, 1, 0, 0), ad(Opcode.LOADN, 5, 37),
      abc(Opcode.GETVARARGS, 2, 0, 0), abc(Opcode.CALL, 0, 1, 1), abc(Opcode.RETURN, 2, 0, 0)],
      { numParams: 1, isVararg: true });
    expect(normalized.prototypes[0]!.instructions.find(i => i.opcode === Opcode.LOADN)?.d).toBe(37);
  });

  it("declines a bounded tail when one incoming path has no open producer", () => {
    const { normalized } = normalize([abc(Opcode.PREPVARARGS, 2, 0, 0), ad(Opcode.LOADN, 5, 37),
      ad(Opcode.JUMPIF, 1, 1), abc(Opcode.GETVARARGS, 2, 0, 0), abc(Opcode.CALL, 0, 0, 1), abc(Opcode.RETURN, 0, 1, 0)],
      { numParams: 2, isVararg: true });
    expect(normalized.prototypes[0]!.instructions.find(i => i.opcode === Opcode.LOADN)?.d).toBe(37);
  });
});

it.each(["known numbers", "unknown divisor", "unordered"] as const)(
  "uses division facts only for primitive operands and retains the live result (%s)", variant => {
    const { normalized } = normalize([
      variant !== "unknown divisor" ? ad(Opcode.LOADN, 0, variant === "unordered" ? 0 : 2) : abc(Opcode.NOP, 0),
      ad(Opcode.LOADN, 1, 0),
      abc(Opcode.DIV, 2, 1, 0),
      ad(Opcode.JUMPIFNOT, 2, 1),
      abc(Opcode.RETURN, 2, 2),
      abc(Opcode.RETURN, 0, 1),
    ], {numParams: 1});
    const p = normalized.prototypes[normalized.mainProtoId]!;
    expect(p.instructions.some(i => i.opcode === Opcode.DIV)).toBe(true);
    expect(p.instructions.some(i => i.opcode === Opcode.JUMPIFNOT)).toBe(variant !== "known numbers");
  },
);

it.each(["same", "different literal", "different polarity"] as const)(
  "joins a constant numeric-loop exit test only when both routes compare identically (%s)", variant => {
    const { normalized } = normalize([
      ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 0, 4), ad(Opcode.LOADN, 1, 1),
      ad(Opcode.FORNPREP, 0, 5), abc(Opcode.MOVE, 5, 2), ad(Opcode.FORNLOOP, 0, -2),
      ad(Opcode.JUMPXEQKN, 4, 6), 0, ad(Opcode.JUMP, 0, 3),
      ad(Opcode.JUMPXEQKN, 4, 3),
      variant === "different literal" ? 1 : variant === "different polarity" ? 0x80000000 : 0,
      ad(Opcode.JUMP, 0, 0), abc(Opcode.RETURN, 5, 2), abc(Opcode.RETURN, 4, 2),
    ], { numParams: 5, constants: [{ kind: "number", value: 3 }, { kind: "number", value: 7 }] });
    expect(normalized.prototypes[normalized.mainProtoId]!.instructions.filter(
      op => op.opcode === Opcode.JUMPXEQKN)).toHaveLength(variant === "same" ? 1 : 2);
  },
);

it.each(["fresh through an adapter", "alternate table", "intervening write"] as const)(
  "uses a table length fact only before the fresh table can be populated or substituted (%s)", variant => {
    const { normalized } = normalize([
      variant === "alternate table" ? ad(Opcode.JUMPIF, 0, 4) : abc(Opcode.NOP, 0),
      abc(Opcode.NEWTABLE, 1), 0,
      variant === "intervening write" ? abc(Opcode.SETTABLEN, 0, 1, 0) : ad(Opcode.JUMP, 0, 1),
      variant === "intervening write" ? abc(Opcode.NOP, 0) : abc(Opcode.RETURN, 0, 1),
      abc(Opcode.LENGTH, 2, 1), ad(Opcode.JUMPXEQKN, 2, 2), 0,
      abc(Opcode.RETURN, 0, 2), abc(Opcode.RETURN, 1, 2),
    ], {numParams: 2, constants: [{kind: "number", value: 0}]});
    const p = normalized.prototypes[normalized.mainProtoId]!;
    expect(p.instructions.some(i => i.opcode === Opcode.JUMPXEQKN)).toBe(variant !== "fresh through an adapter");
  },
);

it.each(["same", "different scratch", "different comparison"] as const)(
  "shares a copied loop exit that prepares the same nil comparison (%s)", variant => {
    const other = variant === "different scratch" ? 7 : 6;
    const { normalized } = normalize([
      ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 0, 4), ad(Opcode.LOADN, 1, 1),
      ad(Opcode.FORNPREP, 0, 6), abc(Opcode.MOVE, 5, 2), ad(Opcode.FORNLOOP, 0, -2),
      abc(Opcode.LOADNIL, 6), ad(Opcode.JUMPIFEQ, 4, 7), 6, ad(Opcode.JUMP, 0, 4),
      abc(Opcode.LOADNIL, other),
      ad(variant === "different comparison" ? Opcode.JUMPIFNOTEQ : Opcode.JUMPIFEQ, 4, 3), other,
      ad(Opcode.JUMP, 0, 0), abc(Opcode.RETURN, 5, 2), abc(Opcode.RETURN, 4, 2),
    ], {numParams: 5});
    const p = normalized.prototypes[normalized.mainProtoId]!;
    expect(p.instructions.filter(i => i.opcode === Opcode.JUMPIFEQ ||
      i.opcode === Opcode.JUMPIFNOTEQ)).toHaveLength(variant === "same" ? 1 : 2);
  },
);

it.each(["same primitive values", "unknown operand"] as const)(
  "uses unordered truth only when both joined numeric lanes prove the quotient (%s)", variant => {
    const { normalized } = normalize([
      ad(Opcode.JUMPIFNOT, 0, 3), ad(Opcode.LOADN, 2, 0), ad(Opcode.LOADN, 3, 0), ad(Opcode.JUMP, 0, 2),
      ad(Opcode.LOADN, 2, 0), variant === "unknown operand" ? abc(Opcode.MOVE, 3, 1) : ad(Opcode.LOADN, 3, 0),
      abc(Opcode.DIV, 4, 2, 3), ad(Opcode.JUMPIFNOT, 4, 1), abc(Opcode.RETURN, 4, 2), abc(Opcode.RETURN, 0, 1),
    ], {numParams: 2});
    const p = normalized.prototypes[normalized.mainProtoId]!;
    expect(p.instructions.some(i => i.opcode === Opcode.JUMPIFNOT && i.a === 4)).toBe(variant === "unknown operand");
    expect(p.instructions.some(i => i.opcode === Opcode.DIV)).toBe(true);
  },
);

it("does not cache an earlier graph across normalization calls",()=>{
 const words=(branch:number)=>[ad(Opcode.JUMPIF,0,branch),ad(Opcode.LOADN,1,5),
  abc(Opcode.RETURN,1,2,0),ad(Opcode.LOADN,1,11),abc(Opcode.RETURN,1,2,0)];
 const decoded=(branch:number)=>decode(proto({numParams:1,instructions:words(branch)})).module;
 const original=decoded(2), replacement=decoded(1);
 const source=original.prototypes[original.mainProtoId]!, fresh=replacement.prototypes[replacement.mainProtoId]!;
 const before=normalizeControlFlow(original).prototypes[original.mainProtoId]!.code.slice();
 source.code=fresh.code;
 source.instructions=fresh.instructions;
 const after=normalizeControlFlow(original).prototypes[original.mainProtoId]!;
 const reference=normalizeControlFlow(replacement).prototypes[replacement.mainProtoId]!;
 expect(after.code).toEqual(reference.code);
 expect(after.instructions).toEqual(reference.instructions);
 expect(before).not.toEqual(after.code);
});
