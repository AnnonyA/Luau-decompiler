import { describe, expect, it } from "vitest";
import { formatNumber } from "../src/decode/Constant.ts";
import { decodeBytecode } from "../src/decode/Decoder.ts";
import { decompile } from "../src/decompile.ts";
import { abc, Opcode, ret } from "./helpers.ts";
import type { WrittenConstant } from "../src/decode/BytecodeWriter.ts";

const pool = (count = 100_001): WrittenConstant[] =>
  Array.from({length: count}, (_, i) => ({kind: "number", value: i + 0.125}));

// Size-framed version 14 fixture. Build frames with Buffer.concat to
// avoid spreading an entire large fixture into one function call.
function varint(value: number): Buffer {
  const bytes: number[] = [];
  do {
    bytes.push(value >= 128 ? (value & 127) | 128 : value);
    value >>>= 7;
  } while (value);
  return Buffer.from(bytes);
}

function frame(values: WrittenConstant[], words: number[]): Buffer {
  const code = Buffer.alloc(words.length * 4);
  words.forEach((word, i) => code.writeUInt32LE(word >>> 0, i * 4));
  const constants = Buffer.alloc(values.length * 9);
  let offset = 0;
  for (const value of values) {
    if (value.kind === "number") {
      constants[offset++] = 2;
      constants.writeDoubleLE(value.value, offset);
      offset += 8;
    } else if (value.kind === "boolean") {
      constants[offset++] = 1;
      constants[offset++] = Number(value.value);
    } else throw new Error("unexpected fixture constant");
  }
  const contents = Buffer.concat([
    Buffer.from([8, 0, 0, 0, 0, 0]), varint(words.length), code,
    varint(values.length), constants.subarray(0, offset), Buffer.alloc(6),
  ]);
  return Buffer.concat([varint(contents.length), contents]);
}

function chunk(...frames: Buffer[]): Buffer {
  return Buffer.concat([Buffer.from([14, 1, 0]), varint(frames.length), ...frames, varint(frames.length - 1)]);
}

describe("packed large numeric constant pools", () => {
  it("preserves original indices, signed zero, and formatting", () => {
    const values = pool();
    values[0] = {kind: "number", value: -0};
    values[1] = {kind: "number", value: -NaN};
    const input = chunk(frame(values, [abc(Opcode.LOADKX, 0), values.length - 1, abc(Opcode.RETURN,0,2)]));
    const c = decodeBytecode(input).module.prototypes[0]!.constants;
    expect(c).toHaveLength(values.length);
    expect(c[0]).toEqual(values[0]);
    expect(c[1]?.kind === "number" && formatNumber(c[1].value)).toBe(formatNumber(-NaN));
    expect(c.slice(-2)).toEqual(values.slice(-2));
    expect(c[values.length]).toBeUndefined();
    expect(100_000 in c).toBe(true);
    const result = decompile(input);
    expect(result.ok && result.source.trim()).toBe("return 100000.125");
  });

  it("keeps bounds and typed-operand checks on the fast numeric pool path", () => {
    const values = pool();
    expect(() => decodeBytecode(chunk(frame(values, [abc(Opcode.LOADKX,0), values.length, ret()]))))
      .toThrow(/LOADKX references missing constant 100001/);
    expect(() => decodeBytecode(chunk(frame(values, [abc(Opcode.GETGLOBAL,0), values.length - 1, ret()]))))
      .toThrow(/GETGLOBAL requires a string constant, got number/);
  });

  it("packs large integer-heavy pools without changing rare wide values or signed zero", () => {
    const values: WrittenConstant[] = Array.from({length: 159_958}, (_, value) => ({kind:"number", value}));
    const wide = [-0, -0x80000000, 2 ** 51, Math.PI, Infinity, -Infinity, -NaN];
    for (const [i, value] of wide.entries()) values[27_100 + 19_001 * i] = {kind:"number", value};
    const input = chunk(frame(values, [abc(Opcode.LOADKX, 0), 159_957, abc(Opcode.RETURN,0,2)]));
    const pool = decodeBytecode(input).module.prototypes[0]!.constants;
    for (const [i, value] of wide.entries()) {
      const stored = pool[27_100 + 19_001 * i];
      expect(stored?.kind === "number" && formatNumber(stored.value)).toBe(formatNumber(value));
      expect(stored?.kind === "number" && Object.is(stored.value,value)).toBe(true);
    }
    expect(pool.at(-1)).toEqual({kind:"number",value:159_957});
  });

  it("reads indexed exact values from all four lanes without retaining the input", () => {
    const boundary = [-0x800001, -0x800000, -32769, -32768, 32767, 32768,
      0x7fffff, 0x800000, -0x80000000, 0x7fffffff, -0, Number.MIN_VALUE, Math.PI, Infinity, -Infinity, -NaN];
    // Mostly int24 values plus roughly 8,900 full-width numbers. The
    // int32+spill representation cannot fit that mix in 1 MiB.
    const values: WrittenConstant[] = Array.from({length:249_001}, (_, i) =>
      ({ kind:"number", value:i%28 === 0 ? i+0.125 : -400_000+i }));
    for (const [i,value] of boundary.entries()) {
      values[30 + i*31] = {kind:"number",value};
      values[values.length-1-i] = {kind:"number",value};
    }
    // Put both signed lane seams on each side of a rank-block boundary.
    for (const [i,value] of [-0x800000, -32769, -32768, 32768, 0x7fffff, 0x800000].entries()) {
      values[61 + i] = {kind:"number",value};
    }
    const bytecode = chunk(frame(values, [abc(Opcode.LOADKX,0), values.length-1, abc(Opcode.RETURN,0,2)]));
    const decoded = decodeBytecode(bytecode).module.prototypes[0]!.constants;
    expect(decompile(bytecode)).toMatchObject({ok:true,source:"return -8388609\n"});
    bytecode.fill(0);
    const firstDifference = values.findIndex((expected,i) => {
      const got = decoded[i];
      return expected.kind !== "number" || got?.kind !== "number" || !Object.is(got.value, expected.value);
    });
    expect(firstDifference).toBe(-1);
    expect(() => decodeBytecode(chunk(frame(values,[ret()])), {
      limits:{maxConstantsPerPrototype:100_000},
    })).toThrow(/constant count 249001 exceeds limit 100000/);
  });

  it("charges compact lanes against the shared byte budget", () => {
    const numbers = (count:number, valueAt:(i:number)=>number): WrittenConstant[] =>
      Array.from({length:count}, (_, i) => ({kind:"number",value:valueAt(i)}));
    const first = frame(numbers(138_000,i => i < 1_000 ? i+0.25 : i),[ret()]);
    const fits = frame(numbers(122_000,i => i+90_000),[ret()]);
    expect(decodeBytecode(chunk(first,fits)).module.prototypes[1]?.constants.at(-1))
      .toEqual({kind:"number",value:211_999});
    // This pool fits the remaining 484,576 bytes on payload alone (442,000)
    // and the combined count is legal. Tags and rank tables push it over.
    const tooManyBytes = frame(numbers(124_000,i => i < 14_000 ? i+0.25 : i+90_000),[ret()]);
    expect(() => decodeBytecode(chunk(first,tooManyBytes)))
      .toThrow(/constant count 124000 exceeds limit 100000/);
    const tooManyEntries = frame(numbers(130_000,i => i%32768),[ret()]);
    expect(() => decodeBytecode(chunk(first,tooManyEntries)))
      .toThrow(/constant count 130000 exceeds limit 100000/);
  });

  it("does not relax an explicit entry count", () => {
    const input = chunk(frame(pool(), [ret()]));
    expect(() => decodeBytecode(input, {limits:{maxConstantsPerPrototype:100_000}}))
      .toThrow(/constant count 100001 exceeds limit 100000/);
  });

  it("expands only verified homogeneous official pools in the CLI path", () => {
    const input = chunk(frame(pool(524_289), [ret()]));
    const extended = {extendedFramedOperations:true, opcodeEncoding:"official"} as const;
    const constants = decodeBytecode(input, extended).module.prototypes[0]!.constants;
    expect(constants.length).toBe(524_289);
    expect(constants[524_288]).toEqual({kind:"number",value:524_288.125});
    expect(() => decodeBytecode(input)).toThrow(/constant count 524289 exceeds limit 100000/);
    expect(() => decodeBytecode(input, {...extended, limits:{maxConstantsPerPrototype:100_000}}))
      .toThrow(/constant count 524289 exceeds limit 100000/);
  });

  it("rejects an oversized mixed pool instead of skipping validation", () => {
    const values = pool();
    values[901] = {kind:"boolean", value: true};
    const input = chunk(frame(values, [ret()]));
    expect(() => decodeBytecode(input)).toThrow(/constant count 100001 exceeds limit 100000/);
  });

  it("bounds packed allocation across prototypes rather than per pool", () => {
    const body = frame(pool(), [ret()]);
    const input = chunk(body, body);
    expect(() => decodeBytecode(input)).toThrow(/constant count 100001 exceeds limit 100000/);
  });

  it("rejects packed pools with more than one mebibyte of numeric payload", () => {
    const input = chunk(frame(pool(131_073), [ret()]));
    expect(() => decodeBytecode(input)).toThrow(/constant count 131073 exceeds limit 100000/);
  });
});


describe("framed instruction and AUX budgets", () => {
  it("counts official instruction boundaries, preserving AUX indices and explicit raw caps", () => {
    const words: number[] = [];
    for (let i = 0; i < 250_000; i++) words.push(abc(Opcode.LOADKX, 0), 0);
    words.push(abc(Opcode.RETURN, 0, 2));
    const bytecode = chunk(frame([{kind:"number", value: 7}], words));
    const decoded = decodeBytecode(bytecode, {opcodeEncoding:"official"}).module.prototypes[0]!;
    expect(decoded.code).toHaveLength(500_001);
    expect(decoded.instructions).toHaveLength(250_001);
    expect(decoded.instructions[249_999]?.constantIndex).toBe(0);
    expect(() => decodeBytecode(bytecode, {opcodeEncoding:"official", limits:{maxInstructionsPerPrototype:500_000}}))
      .toThrow(/instruction count 500001 exceeds limit 500000/);
  });

  const largeFrame = (ops: number, wide: number) => {
    const words: number[] = [];
    for (let i = 0; i < wide; i++) words.push(abc(Opcode.LOADKX, 0), 0);
    for (let i = wide; i < ops - 1; i++) words.push(abc(Opcode.LOADNIL, 0));
    words.push(ret());
    return frame([{kind:"number",value:7}], words);
  };

  it("admits validated extra AUX only against the genuine index savings", () => {
    const bytecode = chunk(largeFrame(420_000, 400_000));
    const decoded = decodeBytecode(bytecode, {opcodeEncoding:"official"}).module.prototypes[0]!;
    expect(decoded.code.length).toBe(820_000);
    expect(decoded.instructions.length).toBe(420_000);
    expect(decoded.instructions[399_999]?.pc).toBe(799_998);
    expect(decoded.instructions[400_000]?.pc).toBe(800_000);
    expect(() => decodeBytecode(bytecode, {opcodeEncoding:"official", limits:{maxInstructionsPerPrototype:500_000}}))
      .toThrow(/instruction count 820000 exceeds limit 500000/);
  });

  it("does not reuse transient savings for every retained code frame", () => {
    const body = largeFrame(420_000, 400_000);
    expect(() => decodeBytecode(chunk(body, body), {opcodeEncoding:"official"}))
      .toThrow(/instruction count 820000 exceeds limit 500000/);
  });

  it("admits a bounded CLI-only extension without changing explicit or default API caps", () => {
    const bytecode = chunk(largeFrame(500_512, 193_000));
    const ordinary = {opcodeEncoding:"official"} as const;
    const extended = {...ordinary, extendedFramedOperations:true};
    expect(() => decodeBytecode(bytecode, ordinary)).toThrow(/exceeds limit 500000/);
    const decoded = decodeBytecode(bytecode, extended).module.prototypes[0]!;
    expect(decoded.instructions).toHaveLength(500_512);
    expect(decoded.code).toHaveLength(693_512);
    expect(() => decodeBytecode(bytecode, {...extended, limits:{maxInstructionsPerPrototype:500_000}}))
      .toThrow(/exceeds limit 500000/);
    expect(() => decodeBytecode(chunk(largeFrame(2_000_001, 193_000)), extended))
      .toThrow(/exceeds limit 500000/);
  });

  it("allows a single official frame to use the available module operations", () => {
    const input = chunk(largeFrame(1_000_001, 520_000));
    const extended = {extendedFramedOperations:true} as const;
    const decoded = decodeBytecode(input, extended).module.prototypes[0]!;
    expect(decoded.instructions.length).toBe(1_000_001);
    expect(decoded.code.length).toBe(1_520_001);
    expect(decoded.instructions[519_999]?.constantIndex).toBe(0);
    expect(() => decodeBytecode(input)).toThrow(/exceeds limit 500000/);
    expect(() => decodeBytecode(input, {...extended, limits:{maxInstructionsPerPrototype:500_000}}))
      .toThrow(/exceeds limit 500000/);
  });

  it("charges extra operations across frames instead of granting a new allowance", () => {
    const first = largeFrame(900_000, 0);
    const second = largeFrame(1_600_001, 0);
    expect(() => decodeBytecode(chunk(first, second), {extendedFramedOperations:true}))
      .toThrow(/instruction count 1600001 exceeds limit 500000/);
  });

  it("charges retained raw word copies across otherwise admissible frames", () => {
    const first = largeFrame(930_000, 929_999);
    const second = largeFrame(900_000, 899_999);
    expect(() => decodeBytecode(chunk(first, second), {extendedFramedOperations:true}))
      .toThrow(/instruction count 1799999 exceeds limit 500000/);
  });

  it("still rejects excess real operations and truncated AUX", () => {
    const singleWord = Array(500_001).fill(abc(Opcode.LOADNIL, 0));
    expect(() => decodeBytecode(chunk(frame([], singleWord)), {opcodeEncoding:"official"}))
      .toThrow(/instruction count 500001 exceeds limit 500000/);
    const words: number[] = [];
    for (let i = 0; i < 250_000; i++) words.push(abc(Opcode.LOADKX, 0), 0);
    words.push(abc(Opcode.LOADKX, 0)); // AUX may not run into metadata.
    expect(() => decodeBytecode(chunk(frame([{kind:"number",value:7}], words)), {opcodeEncoding:"official"}))
      .toThrow(/instruction count 500001 exceeds limit 500000/);
  });
});
