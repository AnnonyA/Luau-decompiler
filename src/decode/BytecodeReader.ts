import type { SafetyLimits } from "../safety/Limits.js";
import { BytecodeError } from "./BytecodeError.js";
import { decodeByteString } from "./BytecodeString.js";

export class BytecodeReader {
  readonly bytes: Uint8Array;
  readonly limits: SafetyLimits;
  private readonly view: DataView;
  offset = 0;

  constructor(bytes: Uint8Array, limits: SafetyLimits) {
    this.bytes = bytes;
    this.limits = limits;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get remaining(): number {
    return this.bytes.length - this.offset;
  }

  get atEnd(): boolean {
    return this.offset >= this.bytes.length;
  }

  private ensure(count: number): void {
    if (count < 0 || this.offset + count > this.bytes.length) {
      throw new BytecodeError("truncated", `expected ${count} more byte(s), ${this.remaining} remaining`, this.offset);
    }
  }

  u8(): number {
    this.ensure(1);
    return this.bytes[this.offset++]!;
  }

  u32(): number {
    this.ensure(4);
    const value = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return value;
  }

  /** Decode a contiguous word stream after checking its full byte extent. */
  u32Array(count: number): Uint32Array {
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new BytecodeError("limit", "invalid code word count", this.offset);
    }
    const size = count * Uint32Array.BYTES_PER_ELEMENT;
    this.ensure(size);
    const words = new Uint32Array(count);
    const start = this.offset;
    for (let i = 0; i < count; i++) words[i] = this.view.getUint32(start + i * 4, true);
    this.offset = start + size;
    return words;
  }

  i32(): number {
    this.ensure(4);
    const value = this.view.getInt32(this.offset, true);
    this.offset += 4;
    return value;
  }

  f32(): number {
    this.ensure(4);
    const value = this.view.getFloat32(this.offset, true);
    this.offset += 4;
    return value;
  }

  f64(): number {
    this.ensure(8);
    const value = this.view.getFloat64(this.offset, true);
    this.offset += 8;
    return value;
  }

  varint(): number {
    let result = 0;
    let shift = 0;
    for (let i = 0; i < 5; i++) {
      const byte = this.u8();
      // The fifth byte may carry only four bits in an unsigned 32-bit LEB128.
      // Reject overflow instead of silently wrapping with bitwise shifts.
      if (i === 4 && (byte & 0x7f) > 0x0f) {
        throw new BytecodeError("varint", "varint exceeds unsigned 32-bit range", this.offset);
      }
      result |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) {
        return result >>> 0;
      }
      shift += 7;
    }
    throw new BytecodeError("varint", "varint exceeded 5 bytes", this.offset);
  }

  varint64(): bigint {
    let result = 0n;
    let shift = 0n;
    for (let i = 0; i < 10; i++) {
      const byte = BigInt(this.u8());
      // The tenth byte may carry only one bit in an unsigned 64-bit LEB128.
      if (i === 9 && (byte & 0x7fn) > 1n) {
        throw new BytecodeError("varint64", "varint64 exceeds unsigned 64-bit range", this.offset);
      }
      result |= (byte & 0x7fn) << shift;
      if ((byte & 0x80n) === 0n) {
        return result;
      }
      shift += 7n;
    }
    throw new BytecodeError("varint64", "varint64 exceeded 10 bytes", this.offset);
  }

  boundedVarint(max: number, label: string): number {
    const value = this.varint();
    if (value > max) {
      throw new BytecodeError("limit", `${label} ${value} exceeds limit ${max}`, this.offset);
    }
    return value;
  }

  bytesOf(length: number): Uint8Array {
    if (length < 0 || length > this.limits.maxSingleStringBytes) {
      throw new BytecodeError("limit", `blob length ${length} exceeds limit`, this.offset);
    }
    this.ensure(length);
    const slice = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return slice;
  }

  utf8(length: number): string {
    const raw = this.bytesOf(length);
    return decodeByteString(raw);
  }

  skipTo(absolute: number): void {
    if (absolute < this.offset || absolute > this.bytes.length) {
      throw new BytecodeError("seek", `cannot skip to ${absolute}`, this.offset);
    }
    this.offset = absolute;
  }
}
