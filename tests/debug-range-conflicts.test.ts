import { describe, expect, it } from "vitest";
import { normalizeControlFlow, normalizationSource } from "../src/decode/NormalizeControlFlow.ts";
import { decompile } from "../src/decompile.ts";
import { abc, ad, compile, decode, Opcode, proto } from "./helpers.ts";

const instructions = [
  ad(Opcode.JUMPIFNOT, 0, 3),
  ad(Opcode.JUMP, 0, 4),
  ad(Opcode.LOADN, 2, 17),
  abc(Opcode.RETURN, 2, 2, 0),
  ad(Opcode.LOADN, 2, 31),
  abc(Opcode.RETURN, 2, 2, 0),
  ad(Opcode.JUMP, 0, -5),
];

describe("conflicting lexical range metadata", () => {
  it("ignores impossible source ranges for reconstruction without changing decoded metadata", () => {
    const plain = proto({ instructions, numParams: 1, maxStackSize: 3 });
    const locals = [
      { name: "fake", register: 2, startPc: 1, endPc: 5 },
      { name: "other", register: 2, startPc: 3, endPc: 6 },
    ];
    const result = decompile(compile(proto({ ...plain, locals })));
    const clean = decompile(compile(plain));
    if (!clean.ok || !result.ok) throw new Error("fixture could not be decompiled");
    expect(result.source).toBe(clean.source);
    expect(result.source).toMatch(/return if .* then 17 else 31/);
    expect(result.module.prototypes[0]!.locals).toEqual(locals);
    const normalized = normalizeControlFlow(result.module).prototypes[0]!;
    expect(normalized.locals).toEqual([]);
    expect(normalizationSource(normalized).locals).toEqual([]);
  });

  it.each([
    ["while", 1, 4, false], ["or", 1, 4, false],
    ["continue", 1, 4, true], ["type", 1, 4, true], ["end", 2, 2, true],
  ] as const)("checks live source aliases (%s at %i..%i)", (name, startPc, endPc, valid) => {
    const locals = [{ name, register: 2, startPc, endPc }];
    const original = decode(proto({ instructions, numParams: 1, maxStackSize: 3, locals })).module;
    const normalized = normalizeControlFlow(original).prototypes[0]!;
    expect(normalizationSource(normalized).locals).toEqual(valid ? locals : []);
    expect(original.prototypes[0]!.locals).toEqual(locals);
  });

  it("keeps disjoint slot reuse, empty ranges nested inlined aliases, and shadowed names in distinct registers", () => {
    const locals = [
      { name: "same", register: 1, startPc: 0, endPc: 3 },
      { name: "same", register: 2, startPc: 1, endPc: 6 },
      { name: "inlined", register: 1, startPc: 1, endPc: 2 },
      { name: "empty", register: 1, startPc: 2, endPc: 2 },
      { name: "later", register: 1, startPc: 3, endPc: 7 },
    ];
    const original = decode(proto({ instructions, numParams: 1, maxStackSize: 3, locals })).module;
    const normalized = normalizeControlFlow(original).prototypes[0]!;
    expect(normalizationSource(normalized).locals).toEqual(locals);
  });
});

describe("numeric preparation versus exit bindings", () => {
  it.each([3, 10])("keeps the loop's bound %s when its register later holds the exit result", bound => {
    const input = proto({ maxStackSize: 5, instructions: [
      ad(Opcode.LOADN, 1, bound), ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 3, 1),
      ad(Opcode.LOADN, 0, 0), ad(Opcode.LOADN, 4, 5), ad(Opcode.FORNPREP, 1, 6),
      ad(Opcode.JUMPIFNOTLE, 4, 4), 3, abc(Opcode.MOVE, 0, 3, 0), ad(Opcode.LOADN, 1, 22),
      ad(Opcode.JUMP, 0, 2), ad(Opcode.FORNLOOP, 1, -6), ad(Opcode.LOADN, 1, 33),
      abc(Opcode.RETURN, 0, 3, 0),
    ] });
    const result = decompile(compile(input));
    if (!result.ok) throw new Error(result.error);
    expect(result.source).toMatch(new RegExp(`for \\w+ = 1, ${bound} do`));
    expect(result.source).toContain("= 22");
    expect(result.source).toContain("= 33");
  });
});
