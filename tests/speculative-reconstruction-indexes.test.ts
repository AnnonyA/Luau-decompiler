import { expect, it } from "vitest";
import { decodeBytecode } from "../src/decode/Decoder.ts";
import { NameAllocator } from "../src/reconstruct/Naming.ts";
import { analyzePrototype, ReconstructionNames, SourceBuilder } from "../src/reconstruct/Reconstructor.ts";
import { abc, ad, compile, Opcode, proto } from "./helpers.ts";

interface Internals {
  definitionUseInfo(register: number, fromPc: number): { count: number; outsideBlock: boolean };
  definitionReadWitnesses: Map<number, Int32Array>;
  definitionWitnessBudget: number;
  phiFamilies: Map<string, Set<string>>;
  phiNames: Map<string, string>;
  phiFamilyWritesAreComplete: boolean;
  loopPhiNames: Map<string, string>;
  phiNameFor(key: string, register: number, pc: number): string;
  setPhiName(key: string, name: string): void;
  restorePhiNames(saved: ReadonlyMap<string, string>): void;
}

function fixture(words: number[], isVararg = false) {
  const {module} = decodeBytecode(compile(proto({
    instructions: words, numParams: 6, maxStackSize: 12, isVararg,
  })), {opcodeEncoding: "official"});
  const p = module.prototypes[module.mainProtoId]!;
  const ir = analyzePrototype(p);
  const builder = () => new SourceBuilder(module, p, ir, new NameAllocator(),
    new Map(), new ReconstructionNames(new Map(), new Set())) as unknown as Internals;
  return { p, ir, builder };
}

it.each([false, true])("activates the use index with an actual CFG (open call: %s)", open => {
  const diamonds = Array.from({length: 70}, () =>
    [ad(Opcode.JUMPIF, 0, 1), abc(Opcode.NOP, 0, 0, 0)]).flat();
  const h = diamonds.length;
  const words = [
    ...diamonds,
    abc(Opcode.MOVE, 5, 4, 0),      // loop header: read old r4 before overwriting it
    ad(Opcode.LOADN, 4, 7),
    ad(Opcode.JUMPIF, 0, 1),
    ad(Opcode.JUMPBACK, 0, -4),
    ...(open ? [abc(Opcode.GETVARARGS, 6, 0, 0),
      abc(Opcode.CALL, 3, 0, 3)] : [ad(Opcode.LOADN, 4, 8)]),
    abc(Opcode.RETURN, 4, 2, 0),
  ];
  const {p, ir, builder} = fixture(words, open);
  expect(ir.cfg.blocks.length).toBeGreaterThanOrEqual(128);
  const test = builder(), walk = builder();
  walk.definitionWitnessBudget = 0;
  expect(test.definitionReadWitnesses.size).toBe(0);
  for (let pc = 0; pc < 24; pc++) test.definitionUseInfo(4, pc);
  expect(test.definitionReadWitnesses.has(4)).toBe(true);
  expect(walk.definitionReadWitnesses.size).toBe(0);
  const semanticClass = ({count, outsideBlock}: {count: number; outsideBlock: boolean}) =>
    ({count: Math.min(count, 2), outsideBlock});
  for (const {pc} of p.instructions) {
    expect(semanticClass(test.definitionUseInfo(4,pc))).toEqual(semanticClass(walk.definitionUseInfo(4,pc)));
  }
  expect(test.definitionUseInfo(4, h + 1)).toEqual(open ?
    {count: 2, outsideBlock: true} : {count: 1, outsideBlock: false});
  if (open) {
    const call = p.instructions.find(i => i.opcode === Opcode.CALL)!;
    expect(call.uses).toContain(4);
    expect(call.defs).toContain(4);
    // A query that begins before the open CALL sees the argument but not
    // the return's use of the replacement value.
    expect(test.definitionUseInfo(4, call.pc - 1)).toEqual({count: 1, outsideBlock: false});
  }
});

it("keeps wide register queries separate and retains exact unindexed counts", () => {
  const b = fixture([
    abc(Opcode.NOP, 0, 0, 0),
    ad(Opcode.LOADN, 0, 5),
    abc(Opcode.MOVE, 2, 0, 0),
    abc(Opcode.MOVE, 3, 0, 0),
    abc(Opcode.MOVE, 4, 0, 0),
    abc(Opcode.RETURN, 0, 2, 0),
  ]).builder();
  b.definitionWitnessBudget = 0;
  expect(b.definitionUseInfo(256, 0)).toEqual({count: 0, outsideBlock: false});
  expect(b.definitionUseInfo(0, 1)).toEqual({count: 4, outsideBlock: false});
  expect(b.definitionUseInfo(0, 5)).toEqual({count: 0, outsideBlock: false});
  expect(b.definitionUseInfo(0, 1)).toEqual({count: 4, outsideBlock: false});
});

it("restores a partial loop PHI write with the original family order and name", () => {
  const words = [
    ad(Opcode.LOADN, 1, 1),
    ...Array.from({length: 4}, (_, i) =>
      [ad(Opcode.JUMPIF, 0, 1), ad(Opcode.LOADN, 1, i + 2)]).flat(),
    abc(Opcode.RETURN, 1, 2, 0),
  ];
  const b = fixture(words).builder();
  const family = [...b.phiFamilies.values()].find(f => f.size >= 2)!;
  const [first, last] = [...family];
  expect(first).toBeDefined();
  expect(last).toBeDefined();
  b.setPhiName("outside:first", "before");
  b.setPhiName(last!, "canonical");
  b.setPhiName("outside:last", "after");
  const canonical = new Map(b.phiNames);
  expect(b.phiFamilyWritesAreComplete).toBe(true);
  b.restorePhiNames(canonical);
  expect([...b.phiNames]).toEqual([...canonical]);
  expect(b.phiNames).not.toBe(canonical);

  b.phiNames.clear();
  b.setPhiName("outside:first", "before");
  const firstSlot = first!.slice("phi:".length);
  const lastSlot = last!.slice("phi:".length);
  const register = Number(firstSlot.split(":")[1]);
  b.loopPhiNames.set(lastSlot, "earlyLoop");
  b.loopPhiNames.set(firstSlot, "lateLoop");
  // Enter the same cache-population path as an owned loop PHI. The two
  // keys are encountered in reverse order, and an unrelated key interleaves.
  expect(b.phiNameFor(last!, register, 0)).toBe("earlyLoop");
  b.setPhiName("outside:last", "after");
  expect(b.phiNameFor(first!, register, 0)).toBe("lateLoop");
  expect(b.phiFamilyWritesAreComplete).toBe(false);
  const partial = new Map(b.phiNames);
  b.restorePhiNames(partial);
  expect([...b.phiNames]).toEqual([
    ["outside:first", "before"],
    ...[...family].map(key => [key, "lateLoop"]),
    ["outside:last", "after"],
  ]);
  expect(partial.get(last!)).toBe("earlyLoop");
});
