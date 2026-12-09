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

  it("does not relax an explicit entry count", () => {
    const input = chunk(frame(pool(), [ret()]));
    expect(() => decodeBytecode(input, {limits:{maxConstantsPerPrototype:100_000}}))
      .toThrow(/constant count 100001 exceeds limit 100000/);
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
