import { mergeLimits, type SafetyLimits } from "../safety/Limits.js";
import { BytecodeError } from "./BytecodeError.js";
import { BytecodeReader } from "./BytecodeReader.js";
import {
  LBC_TYPE_VERSION_MAX,
  LBC_TYPE_VERSION_MIN,
  LBC_VERSION_CLASSES,
  profileFor,
  type BytecodeProfile,
} from "./BytecodeProfile.js";
import { decodeImportPath, type LuauConstant } from "./Constant.js";
import { decodeCodeStream } from "./DecodedInstruction.js";
import { ConstantTag, Opcode, instructionWidth, opcodeDescriptor } from "./Opcode.js";
import type { BytecodeModule, FeedbackSlot, LocalDebugInfo, Prototype, UserdataType } from "./Prototype.js";

export type OpcodeEncoding = "auto" | "official" | "roblox";

export interface DecodeOptions {
  limits?: Partial<SafetyLimits>;
  opcodeEncoding?: OpcodeEncoding;
  /** Bounded local CLI path for official framed code; explicit limits still win. */
  extendedFramedOperations?: boolean;
}

export interface DecodeResult {
  module: BytecodeModule;
  profile: BytecodeProfile;
}

// Retain the conservative defaults for callers that did not opt in to
// framed local decoding. Bounds below are independent of Rosetta or tooling.
const CLI_MAX_FRAMED_BYTES = 32 * 1024 * 1024;
const CLI_EXTRA_OPERATIONS_PER_MODULE = 1_500_000;
// Bound actual retained word copies in the expanded path. A single large
// official frame can spend the module budget; no per-frame reserve is reused.
const CLI_EXTRA_CODE_BYTES_PER_MODULE = 10 * 1024 * 1024;
const CLI_PACKED_NUMERIC_BYTES = 8 * 1024 * 1024;
const CLI_PACKED_NUMERIC_ENTRIES = CLI_PACKED_NUMERIC_BYTES / Float64Array.BYTES_PER_ELEMENT;
// Only pools constructed after checking every numeric tag and the full
// framed extent can omit the later heterogeneous template walk.
const packedNumericPools = new WeakSet<LuauConstant[]>();

export function decodeBytecode(input: Uint8Array | ArrayBuffer, options: DecodeOptions = {}): DecodeResult {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const limits = mergeLimits(options.limits);
  if (bytes.length === 0) {
    throw new BytecodeError("empty", "bytecode is empty");
  }
  const extendedFramedSize =
    options.extendedFramedOperations === true &&
    options.limits?.maxBytecodeBytes === undefined &&
    options.opcodeEncoding !== "roblox" &&
    bytes[0]! >= 12;
  const maxInputBytes = extendedFramedSize ? CLI_MAX_FRAMED_BYTES : limits.maxBytecodeBytes;
  if (bytes.length > maxInputBytes) {
    throw new BytecodeError("limit", `bytecode size ${bytes.length} exceeds limit ${maxInputBytes}`);
  }

  const reader = new BytecodeReader(bytes, limits);
  const version = reader.u8();
  if (version === 0) {
    const message = new TextDecoder().decode(bytes.subarray(1));
    throw new BytecodeError("compile-error", message || "compiler produced an error blob");
  }

  let typesVersion = 0;
  if (version >= 4) {
    typesVersion = reader.u8();
    if (typesVersion < LBC_TYPE_VERSION_MIN || typesVersion > LBC_TYPE_VERSION_MAX) {
      throw new BytecodeError("type-version", `unsupported type version ${typesVersion}`);
    }
  }

  const profile = profileFor(version, typesVersion);
  if (profile.status === "unsupported") {
    throw new BytecodeError("version", profile.notes[0] ?? `unsupported bytecode version ${version}`);
  }

  const strings = readStringTable(reader, limits);
  const userdataTypes = typesVersion === 3 ? readUserdataTypes(reader, strings, limits) : [];
  const protoCount = reader.boundedVarint(limits.maxPrototypeCount, "prototype count");
  const prototypes: Prototype[] = [];
  const encoding: OpcodeEncodingState = { value: options.opcodeEncoding ?? "auto" };

  // Large homogeneous number pools use a compact, separately bounded
  // representation. An explicitly supplied constant count remains a hard cap.
  const numericPoolBudget: PackedNumericBudget = {
    remaining: options.limits?.maxConstantsPerPrototype === undefined ? PACKED_NUMERIC_BYTES : 0,
    entries: PACKED_NUMERIC_BYTES / Int32Array.BYTES_PER_ELEMENT,
    extended: false,
  };
  // Track retained over-cap raw code module-wide. The old PC Set was
  // transient (one prototype at a time), so credit only the largest
  // validation-index saving, never the sum of savings across prototypes.
  // An explicit instruction limit keeps its raw-word meaning.
  const extendNumericPool = options.extendedFramedOperations === true &&
    options.limits?.maxConstantsPerPrototype === undefined;
  const auxStorageBudget = options.limits?.maxInstructionsPerPrototype === undefined
    ? {
        used: 0,
        transientCredit: 0,
        extraOperationsLeft: options.extendedFramedOperations ? CLI_EXTRA_OPERATIONS_PER_MODULE : 0,
        extraCodeBytesLimit: options.extendedFramedOperations ? CLI_EXTRA_CODE_BYTES_PER_MODULE : undefined,
      }
    : undefined;
  for (let id = 0; id < protoCount; id++) {
    const prototype = readPrototype(reader, id, version, typesVersion, strings, limits, encoding, numericPoolBudget, auxStorageBudget, extendNumericPool);
    if (bytes.length > limits.maxBytecodeBytes && encoding.value !== "official") {
      throw new BytecodeError("limit", `bytecode size ${bytes.length} exceeds limit ${limits.maxBytecodeBytes}`);
    }
    prototypes.push(prototype);
  }
  if (bytes.length > limits.maxBytecodeBytes && prototypes.length === 0) {
    throw new BytecodeError("limit", `bytecode size ${bytes.length} exceeds limit ${limits.maxBytecodeBytes}`);
  }
  if (encoding.value === "roblox") {
    profile.notes.push("Roblox opcode encoding was detected and normalized");
  }

  const mainProtoId = reader.varint();
  if (mainProtoId >= prototypes.length) {
    throw new BytecodeError("main", `main prototype ${mainProtoId} is out of range`);
  }
  if (encoding.value === "roblox" && reader.remaining === 24) {
    reader.skipTo(reader.bytes.length);
    profile.notes.push("Roblox bytecode trailer was recognized as opaque metadata");
  }
  if (!reader.atEnd) {
    throw new BytecodeError("trailing", `unused trailing bytes after main prototype`, reader.offset);
  }

  validateReferences(prototypes, strings, profile);
  return { module: { version, typesVersion, strings, userdataTypes, prototypes, mainProtoId }, profile };
}

function readStringTable(reader: BytecodeReader, limits: SafetyLimits): string[] {
  const count = reader.boundedVarint(limits.maxStringCount, "string count");
  const strings: string[] = [];
  let total = 0;
  for (let i = 0; i < count; i++) {
    const length = reader.varint();
    total += length;
    if (total > limits.maxStringBytes) {
      throw new BytecodeError("limit", "string table exceeds configured byte budget", reader.offset);
    }
    strings.push(reader.utf8(length));
  }
  return strings;
}

function readUserdataTypes(reader: BytecodeReader, strings: string[], limits: SafetyLimits): UserdataType[] {
  const types: UserdataType[] = [];
  let index = reader.u8();
  let seen = 0;
  while (index !== 0) {
    if (++seen > limits.maxUserdataTypes + 1) {
      throw new BytecodeError("limit", "userdata type remapping table is too large", reader.offset);
    }
    const name = readStringRef(reader, strings);
    types.push({ index, name });
    index = reader.u8();
  }
  return types;
}

function readStringRef(reader: BytecodeReader, strings: string[]): string {
  const id = reader.varint();
  if (id === 0) {
    return "";
  }
  const value = strings[id - 1];
  if (value === undefined) {
    throw new BytecodeError("string-ref", `string id ${id} is out of range`, reader.offset);
  }
  return value;
}

function optionalStringRef(reader: BytecodeReader, strings: string[]): string | undefined {
  const id = reader.varint();
  if (id === 0) {
    return undefined;
  }
  const value = strings[id - 1];
  if (value === undefined) {
    throw new BytecodeError("string-ref", `string id ${id} is out of range`, reader.offset);
  }
  return value;
}

interface OpcodeEncodingState {
  value: OpcodeEncoding;
}

function readPrototype(
  reader: BytecodeReader,
  id: number,
  version: number,
  typesVersion: number,
  strings: string[],
  limits: SafetyLimits,
  encoding: OpcodeEncodingState,
  numericPoolBudget: PackedNumericBudget,
  auxStorageBudget: { used: number; transientCredit: number; extraOperationsLeft: number; extraCodeBytesLimit?: number } | undefined,
  extendNumericPool: boolean,
): Prototype {
  let protoSize = 0;
  let protoStart = reader.offset;
  if (version >= 12) {
    protoSize = reader.varint();
    protoStart = reader.offset;
  }

  const maxStackSize = reader.u8();
  const numParams = reader.u8();
  const numUpvalues = reader.u8();
  if (numUpvalues > limits.maxUpvalues) {
    throw new BytecodeError("limit", `upvalue count ${numUpvalues} exceeds limit ${limits.maxUpvalues}`, reader.offset);
  }
  const isVararg = reader.u8() !== 0;
  let flags = 0;
  let typeInfo: Uint8Array | undefined;

  if (version >= 4) {
    flags = reader.u8();
    const typeSize = reader.boundedVarint(limits.maxTypeInfoBytes, "typeinfo size");
    if (typeSize > 0) {
      typeInfo = reader.bytesOf(typeSize);
    }
  }

  const codeSize = reader.varint();
  let confirmFramedEncoding = false;
  if (codeSize > limits.maxInstructionsPerPrototype) {
    const maxOperations = limits.maxInstructionsPerPrototype;
    confirmFramedEncoding = auxStorageBudget !== undefined &&
      auxStorageBudget.extraOperationsLeft > 0 && encoding.value === "auto" && version >= 12;
    const operations = auxStorageBudget && version >= 12 && (encoding.value === "official" || confirmFramedEncoding)
      ? countFramedOperations(
          reader, codeSize, protoStart + protoSize,
          maxOperations + auxStorageBudget.extraOperationsLeft,
        )
      : undefined;
    if (!auxStorageBudget || operations === undefined) {
      throw new BytecodeError("limit", `instruction count ${codeSize} exceeds limit ${maxOperations}`, reader.offset);
    }
    const wordBytes = Uint32Array.BYTES_PER_ELEMENT;
    const extra = (codeSize - maxOperations) * wordBytes;
    // Account for the prior PC index at only one 32-bit unit per occupied
    // slot (no Set/table overhead); charge the entire replacement bitmap.
    const credit = Math.max(auxStorageBudget.transientCredit, operations * wordBytes - jumpBitmapBytes(codeSize));
    const retainedCodeLimit = auxStorageBudget.extraCodeBytesLimit ?? 256 * 1024 + credit;
    if (auxStorageBudget.used + extra > retainedCodeLimit) {
      throw new BytecodeError("limit", `instruction count ${codeSize} exceeds limit ${maxOperations}`, reader.offset);
    }
    auxStorageBudget.used += extra;
    auxStorageBudget.extraOperationsLeft -= Math.max(0, operations - maxOperations);
    auxStorageBudget.transientCredit = credit;
  }
  let code = reader.u32Array(codeSize);
  if (confirmFramedEncoding) {
    // The admission count used official opcode boundaries. Do not retry this
    // expanded frame with a different encoding if official validation fails.
    validateInstructionStream(code, id);
    encoding.value = "official";
  } else {
    code = normalizeInstructionStream(code, id, encoding);
  }

  if (extendNumericPool && !numericPoolBudget.extended && version >= 12 && encoding.value === "official") {
    numericPoolBudget.remaining += CLI_PACKED_NUMERIC_BYTES - PACKED_NUMERIC_BYTES;
    numericPoolBudget.entries += CLI_PACKED_NUMERIC_ENTRIES - PACKED_NUMERIC_BYTES / Int32Array.BYTES_PER_ELEMENT;
    numericPoolBudget.extended = true;
  }
  const constantCount = reader.varint();
  let constants: LuauConstant[];
  if (constantCount > limits.maxConstantsPerPrototype) {
    const packed = version >= 12 && readPackedNumericPool(reader, constantCount, protoStart + protoSize, numericPoolBudget);
    if (!packed) {
      throw new BytecodeError("limit", `constant count ${constantCount} exceeds limit ${limits.maxConstantsPerPrototype}`, reader.offset);
    }
    constants = packed;
  } else {
    constants = [];
    for (let i = 0; i < constantCount; i++) {
      constants.push(readConstant(reader, strings, constants, limits));
    }
  }

  const childCount = reader.boundedVarint(limits.maxChildPrototypes, "child prototype count");
  const childProtoIds: number[] = [];
  for (let i = 0; i < childCount; i++) {
    childProtoIds.push(reader.varint());
  }

  const lineDefined = reader.varint();
  const debugName = optionalStringRef(reader, strings);

  let lineInfo: Prototype["lineInfo"];
  if (reader.u8() !== 0) {
    const lineGapLog2 = reader.u8();
    const intervals = ((codeSize - 1) >> lineGapLog2) + 1;
    const deltas = new Uint8Array(codeSize);
    for (let i = 0; i < codeSize; i++) {
      deltas[i] = reader.u8();
    }
    const absolute = new Int32Array(intervals);
    for (let i = 0; i < intervals; i++) {
      absolute[i] = reader.i32();
    }
    lineInfo = { lineGapLog2, deltas, absolute };
  }

  const locals: LocalDebugInfo[] = [];
  const upvalueNames: string[] = [];
  if (reader.u8() !== 0) {
    const localCount = reader.boundedVarint(limits.maxLocals, "local count");
    for (let i = 0; i < localCount; i++) {
      locals.push({
        name: readStringRef(reader, strings),
        startPc: reader.varint(),
        endPc: reader.varint(),
        register: reader.u8(),
      });
    }
    const upvalueCount = reader.varint();
    if (upvalueCount !== numUpvalues) {
      throw new BytecodeError("upvalues", `debug upvalue count ${upvalueCount} != proto nups ${numUpvalues}`, reader.offset);
    }
    for (let i = 0; i < upvalueCount; i++) {
      upvalueNames.push(readStringRef(reader, strings));
    }
  }

  const feedback: FeedbackSlot[] = [];
  if (version >= 11) {
    const feedbackSize = reader.boundedVarint(limits.maxFeedbackSlots, "feedback slots");
    for (let i = 0; i < feedbackSize; i++) {
      const kind = reader.u8();
      const pc = reader.varint();
      feedback.push({ kind, pc });
    }
  }

  let cost: bigint | undefined;
  if (version >= 12 && (flags & 8) !== 0) {
    cost = reader.varint64();
  }

  if (version >= 12) {
    reader.skipTo(protoStart + protoSize);
  }

  return {
    id,
    maxStackSize,
    numParams,
    numUpvalues,
    isVararg,
    flags,
    typeInfo,
    code,
    instructions: decodeCodeStream(code, constants.length),
    constants,
    childProtoIds,
    lineDefined,
    debugName,
    lineInfo,
    locals,
    upvalueNames,
    feedback,
    cost,
  };
}

/** Count opcode boundaries in the encoded frame; raw AUX data never starts
 * an instruction and may contain arbitrary low-byte values. The ordinary
 * decoder still validates operands, references, and proto metadata. */
function countFramedOperations(
  reader: BytecodeReader, words: number, frameEnd: number, instructionsLimit: number,
): number | undefined {
  const start = reader.offset;
  if (frameEnd > reader.bytes.length || start + words * Uint32Array.BYTES_PER_ELEMENT >= frameEnd) return;
  let instructions = 0;
  let pc = 0;
  while (pc < words) {
    const opcode = reader.bytes[start + pc * 4]!;
    if (!opcodeDescriptor(opcode) || ++instructions > instructionsLimit) return;
    pc += instructionWidth(opcode);
  }
  return pc === words ? instructions : undefined;
}

const PACKED_NUMERIC_BYTES = 1 << 20;
type PackedNumericBudget = { remaining: number; entries: number; extended: boolean };

/** Check the entire fixed-width layout before allocating. Never admit
 * oversized mixed pools, template payloads, or a cross-prototype read. */
function readPackedNumericPool(
  reader: BytecodeReader, count: number, protoEnd: number, budget: PackedNumericBudget,
): LuauConstant[] | undefined {
  const wire = count * 9, start = reader.offset;
  let stored = count * Float64Array.BYTES_PER_ELEMENT;
  // Preserve the old aggregate entry ceiling even for more compact values.
  if (count > budget.entries ||
      count * Int16Array.BYTES_PER_ELEMENT > budget.remaining ||
      wire > reader.remaining || start + wire > protoEnd) return;
  const bytes = reader.bytes;
  for (let i = 0; i < count; i++) {
    if (bytes[start + i * 9] !== ConstantTag.NUMBER) return;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset + start, wire);
  const wireNumber = (i: number): number => view.getFloat64(i * 9 + 1, true);
  let readNumber: (i: number) => number;
  if (stored <= budget.remaining) {
    const values = new Float64Array(count);
    for (let i = 0; i < count; i++) values[i] = wireNumber(i);
    readNumber = i => values[i]!;
  } else {
    // Try exact int32 storage plus a sorted spill for uncommon full-width
    // values. Object.is deliberately excludes -0 from the int32 lane.
    const spillMarker = -0x80000000;
    const isNarrow = (n: number) => n !== spillMarker && Object.is(n | 0, n);
    const spillBytes = Uint32Array.BYTES_PER_ELEMENT + Float64Array.BYTES_PER_ELEMENT;
    stored = count * Int32Array.BYTES_PER_ELEMENT;
    let spillCount = 0;
    for (let i = 0; i < count; i++) {
      if (!isNarrow(wireNumber(i))) {
        stored += spillBytes;
        if (stored > budget.remaining) break;
        spillCount++;
      }
    }
    if (stored > budget.remaining) {
      const packed = packNumericLanes(view, count, budget.remaining);
      if (!packed) return;
      ({ stored, readNumber } = packed);
    } else {
      const narrow = new Int32Array(count);
      const spillIndices = new Uint32Array(spillCount);
      const spill = new Float64Array(spillCount);
      let next = 0;
      for (let i = 0; i < count; i++) {
        const n = wireNumber(i);
        if (isNarrow(n)) narrow[i] = n;
        else {
          narrow[i] = spillMarker;
          spillIndices[next] = i;
          spill[next++] = n;
        }
      }
      readNumber = i => {
        const n = narrow[i]!;
        if (n !== spillMarker) return n;
        let lo = 0, hi = spillCount;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (spillIndices[mid]! < i) lo = mid + 1;
          else hi = mid;
        }
        return spill[lo]!;
      };
    }
  }
  reader.skipTo(start + wire);
  budget.remaining -= stored;
  budget.entries -= count;
  // The engine's consumers retain indexed access and the ordinary array
  // iteration protocol without retaining a boxed object for each entry.
  const target = new Array<LuauConstant>(count);
  const index = (key: PropertyKey) => {
    if (typeof key !== "string") return -1;
    const i = Number(key);
    return i >= 0 && i < count && Number.isInteger(i) && String(i) === key ? i : -1;
  };
  const at = (i: number): LuauConstant => ({kind: "number", value: readNumber(i)});
  const packed = new Proxy(target, {
    get(array, key, receiver) {
      const i = index(key);
      return i < 0 ? Reflect.get(array, key, receiver) : at(i);
    },
    has(array, key) { return index(key) >= 0 || Reflect.has(array, key); },
    getOwnPropertyDescriptor(array, key) {
      const i = index(key);
      return i < 0 ? Reflect.getOwnPropertyDescriptor(array, key) : {
        value: at(i), writable: false, configurable: true, enumerable: true,
      };
    },
    ownKeys: () => [...Array.from({length: count}, (_, i) => String(i)), "length"],
    set: () => false,
    defineProperty: () => false,
    deleteProperty: () => false,
    preventExtensions: () => false,
  });
  packedNumericPools.add(packed);
  return packed;
}

/** Fallback for pools whose exact values need fewer bytes than int32+spill.
 * The first pass sizes all backing buffers; no candidate is allocated until
 * its complete retained cost is known. Three ranks every 32 entries bound
 * indexed reads to at most 31 preceding tags. The fourth rank is implied. */
function packNumericLanes(view: DataView, count: number, budget: number):
  { stored: number; readNumber: (index: number) => number } | undefined {
  const width = [2, 3, 4, 8] as const;
  const laneFor = (value: number) => {
    if (!Object.is(value | 0, value)) return 3;
    if (value >= -0x8000 && value <= 0x7fff) return 0;
    return value >= -0x800000 && value <= 0x7fffff ? 1 : 2;
  };
  const tagSize = Math.ceil(count / 4);
  const rankSize = Math.ceil(count / 32) * 3;
  let stored = tagSize + rankSize * Uint32Array.BYTES_PER_ELEMENT;
  const counts = [0, 0, 0, 0];
  for (let i = 0; i < count; i++) {
    const lane = laneFor(view.getFloat64(i * 9 + 1, true));
    stored += width[lane];
    if (stored > budget) return;
    counts[lane]!++;
  }

  const tags = new Uint8Array(tagSize);
  const ranks = new Uint32Array(rankSize);
  const i16 = new Int16Array(counts[0]!);
  const i24 = new Uint8Array(counts[1]! * 3);
  const i32 = new Int32Array(counts[2]!);
  const f64 = new DataView(new ArrayBuffer(counts[3]! * 8));
  const positions = [0, 0, 0, 0];
  for (let i = 0; i < count; i++) {
    if ((i & 31) === 0) {
      const rank = (i >>> 5) * 3;
      for (let lane = 0; lane < 3; lane++) ranks[rank + lane] = positions[lane]!;
    }
    const offset = i * 9 + 1;
    const value = view.getFloat64(offset, true);
    const lane = laneFor(value);
    tags[i >>> 2] = tags[i >>> 2]! | (lane << ((i & 3) * 2));
    const j = positions[lane]!++;
    if (lane === 0) i16[j] = value;
    else if (lane === 1) {
      i24[3 * j] = value & 0xff;
      i24[3 * j + 1] = (value >>> 8) & 0xff;
      i24[3 * j + 2] = (value >>> 16) & 0xff;
    } else if (lane === 2) i32[j] = value;
    else {
      // Copy wire bits directly, including any NaN payload and signed zero.
      f64.setUint32(8 * j, view.getUint32(offset, true), true);
      f64.setUint32(8 * j + 4, view.getUint32(offset + 4, true), true);
    }
  }
  const tagAt = (i: number) => (tags[i >>> 2]! >>> ((i & 3) * 2)) & 3;
  return { stored, readNumber(i) {
    const lane = tagAt(i);
    const start = i & ~31;
    const rank = (i >>> 5) * 3;
    let j = lane === 3 ? start - ranks[rank]! - ranks[rank + 1]! - ranks[rank + 2]! : ranks[rank + lane]!;
    for (let k = start; k < i; k++) if (tagAt(k) === lane) j++;
    switch (lane) {
      case 0: return i16[j]!;
      case 1: return (i24[3 * j]! << 8 | i24[3 * j + 1]! << 16 | i24[3 * j + 2]! << 24) >> 8;
      case 2: return i32[j]!;
      default: return f64.getFloat64(8 * j, true);
    }
  }};
}

function readConstant(reader: BytecodeReader, strings: string[], prior: LuauConstant[], limits: SafetyLimits): LuauConstant {
  const tag = reader.u8();
  switch (tag) {
    case ConstantTag.NIL:
      return { kind: "nil" };
    case ConstantTag.BOOLEAN:
      return { kind: "boolean", value: reader.u8() !== 0 };
    case ConstantTag.NUMBER:
      return { kind: "number", value: reader.f64() };
    case ConstantTag.STRING: {
      const id = reader.varint();
      if (id === 0) {
        return { kind: "string", value: "", stringId: 0 };
      }
      const value = strings[id - 1];
      if (value === undefined) {
        throw new BytecodeError("string-ref", `constant string id ${id} is out of range`, reader.offset);
      }
      return { kind: "string", value, stringId: id };
    }
    case ConstantTag.IMPORT: {
      const importId = reader.u32();
      const count = importId >>> 30;
      // Import components are indices into *earlier string constants*.
      // Never invent kNNN names for malformed imports: those identifiers
      // silently change the meaning of the reconstructed Luau program.
      if (count === 0) {
        throw new BytecodeError("import-ref", "import constant has no path components", reader.offset);
      }
      const indices = [(importId >>> 20) & 1023, (importId >>> 10) & 1023, importId & 1023];
      for (let i = 0; i < count; i++) {
        const index = indices[i]!;
        if (prior[index]?.kind !== "string") {
          throw new BytecodeError(
            "import-ref",
            `import component ${i} references missing or non-string constant ${index}`,
            reader.offset,
          );
        }
      }
      return { kind: "import", id: importId, path: decodeImportPath(importId, collectIndexedStrings(prior)) };
    }
    case ConstantTag.TABLE: {
      // A template cannot refer to more keys than the bounded constant pool.
      // Check before allocating or scanning attacker-controlled entries.
      const keyCount = reader.boundedVarint(limits.maxConstantsPerPrototype, "table key count");
      const keys: number[] = [];
      for (let i = 0; i < keyCount; i++) {
        keys.push(reader.varint());
      }
      return { kind: "table", keys };
    }
    case ConstantTag.TABLE_WITH_CONSTANTS: {
      const keyCount = reader.boundedVarint(limits.maxConstantsPerPrototype, "table entry count");
      const entries: Array<{ key: number; value: number }> = [];
      for (let i = 0; i < keyCount; i++) {
        entries.push({ key: reader.varint(), value: reader.i32() });
      }
      return { kind: "tableWithConstants", entries };
    }
    case ConstantTag.CLOSURE:
      return { kind: "closure", protoId: reader.varint() };
    case ConstantTag.VECTOR:
      return {
        kind: "vector",
        x: reader.f32(),
        y: reader.f32(),
        z: reader.f32(),
        w: reader.f32(),
        precise: false,
      };
    case ConstantTag.VECTORD:
      return {
        kind: "vector",
        x: reader.f64(),
        y: reader.f64(),
        z: reader.f64(),
        w: reader.f64(),
        precise: true,
      };
    case ConstantTag.INTEGER: {
      const negative = reader.u8() !== 0;
      const magnitude = reader.varint64();
      const value = negative ? -magnitude : magnitude;
      return { kind: "integer", value };
    }
    case ConstantTag.CLASS_SHAPE: {
      const classNameId = reader.varint();
      const numProperties = reader.boundedVarint(limits.maxConstantsPerPrototype, "class property count");
      const numMethods = reader.boundedVarint(limits.maxConstantsPerPrototype, "class method count");
      if (numProperties + numMethods > limits.maxConstantsPerPrototype) {
        throw new BytecodeError("limit", "class member count exceeds constant pool limit", reader.offset);
      }
      const members: number[] = [];
      for (let i = 0; i < numProperties + numMethods; i++) {
        members.push(reader.varint());
      }
      return { kind: "classShape", classNameId, members };
    }
    default:
      throw new BytecodeError("constant", `unknown constant tag ${tag}`, reader.offset);
  }
}

function collectIndexedStrings(constants: LuauConstant[]): string[] {
  return constants.map((constant) => (constant.kind === "string" ? constant.value : ""));
}

const ROBLOX_OPCODE_DECODE_MULTIPLIER = 203;

function normalizeInstructionStream(
  code: Uint32Array,
  protoId: number,
  encoding: OpcodeEncodingState,
): Uint32Array {
  if (encoding.value === "official") {
    validateInstructionStream(code, protoId);
    return code;
  }
  if (encoding.value === "roblox") {
    return normalizeRobloxOpcodes(code, protoId);
  }

  try {
    validateInstructionStream(code, protoId);
    encoding.value = "official";
    return code;
  } catch (officialError) {
    try {
      const normalized = normalizeRobloxOpcodes(code, protoId);
      encoding.value = "roblox";
      return normalized;
    } catch {
      throw officialError;
    }
  }
}

function normalizeRobloxOpcodes(code: Uint32Array, protoId: number): Uint32Array {
  const normalized = code.slice();
  let pc = 0;
  while (pc < normalized.length) {
    const word = normalized[pc]!;
    const encodedOpcode = word & 0xff;
    const opcode = (encodedOpcode * ROBLOX_OPCODE_DECODE_MULTIPLIER) & 0xff;
    const descriptor = opcodeDescriptor(opcode);
    if (!descriptor) {
      throw new BytecodeError(
        "opcode",
        `unknown Roblox-encoded opcode ${encodedOpcode} in prototype ${protoId} at pc ${pc}`,
      );
    }
    normalized[pc] = (word & 0xffffff00) | opcode;
    const width = instructionWidth(opcode);
    if (pc + width > normalized.length) {
      throw new BytecodeError(
        "aux",
        `opcode ${descriptor.name} in prototype ${protoId} at pc ${pc} is missing its AUX word`,
      );
    }
    pc += width;
  }
  validateInstructionStream(normalized, protoId);
  return normalized;
}

function validateInstructionStream(code: Uint32Array, protoId: number): void {
  let pc = 0;
  while (pc < code.length) {
    const opcode = code[pc]! & 0xff;
    const descriptor = opcodeDescriptor(opcode);
    if (!descriptor) {
      throw new BytecodeError("opcode", `unknown opcode ${opcode} in prototype ${protoId} at pc ${pc}`);
    }
    const width = instructionWidth(opcode);
    if (pc + width > code.length) {
      throw new BytecodeError(
        "aux",
        `opcode ${descriptor.name} in prototype ${protoId} at pc ${pc} is missing its AUX word`,
      );
    }
    if (opcode === Opcode.NEWCLOSURE) {
      const captures = countFollowingCaptures(code, pc + width);
      if (pc + width + captures > code.length) {
        throw new BytecodeError("capture", `NEWCLOSURE in prototype ${protoId} at pc ${pc} is truncated`);
      }
    }
    pc += width;
  }
}

function countFollowingCaptures(code: Uint32Array, start: number): number {
  let count = 0;
  let pc = start;
  while (pc < code.length && (code[pc]! & 0xff) === Opcode.CAPTURE) {
    count += 1;
    pc += 1;
  }
  return count;
}

function jumpBitmapBytes(words: number): number {
  return Math.ceil(words / 8);
}

function validateReferences(prototypes: Prototype[], _strings: string[], profile: BytecodeProfile): void {
  for (const proto of prototypes) {
    // DUPTABLE templates contain indices of string constants. The
    // reconstruction layer previously skipped missing or non-string keys,
    // silently dropping table fields from the recovered source.
    const templateCount = packedNumericPools.has(proto.constants) ? 0 : proto.constants.length;
    for (let templateIndex = 0; templateIndex < templateCount; templateIndex++) {
      const template = proto.constants[templateIndex]!;
      if (template.kind !== "table" && template.kind !== "tableWithConstants") {
        continue;
      }
      const keys = template.kind === "table"
        ? template.keys
        : template.entries.map((entry) => entry.key);
      for (const keyIndex of keys) {
        if (keyIndex < 0 || keyIndex >= proto.constants.length) {
          throw new BytecodeError(
            "constant-ref",
            `prototype ${proto.id} table constant ${templateIndex} references missing key constant ${keyIndex}`,
          );
        }
        if (proto.constants[keyIndex]?.kind !== "string") {
          throw new BytecodeError(
            "constant-kind",
            `prototype ${proto.id} table constant ${templateIndex} requires a string key at constant ${keyIndex}`,
          );
        }
      }
    }
    // Instructions carrying AUX consume two words; the second word is data,
    // not a valid jump destination. Preserve real instruction boundaries for
    // both ordinary branches and optimized FASTCALL skip targets.
    let instructionStarts: Uint8Array | undefined;
    const isInstructionStart = (pc: number): boolean => {
      if (!instructionStarts) {
        instructionStarts = new Uint8Array(jumpBitmapBytes(proto.code.length));
        for (const {pc: start} of proto.instructions) {
          const slot = start >>> 3;
          instructionStarts[slot] = instructionStarts[slot]! | (1 << (start & 7));
        }
      }
      return (instructionStarts[pc >>> 3]! & (1 << (pc & 7))) !== 0;
    };
    // The Luau closure constructors (NEWCLOSURE and DUPCLOSURE) may
    // each be followed by a capture list. Recover the child from either
    // the prototype table or the DUPCLOSURE constant before checking arity.
    const ownedCaptures = new Set<number>();
    for (let index = 0; index < proto.instructions.length; index++) {
      const insn = proto.instructions[index]!;
      if (insn.opcode !== Opcode.NEWCLOSURE && insn.opcode !== Opcode.DUPCLOSURE) {
        continue;
      }
      const childId = insn.opcode === Opcode.NEWCLOSURE
        ? proto.childProtoIds[insn.d]
        : (proto.constants[insn.d]?.kind === "closure"
          ? (proto.constants[insn.d] as Extract<LuauConstant, { kind: "closure" }>).protoId
          : undefined);
      const child = childId === undefined ? undefined : prototypes[childId];
      if (!child) {
        // Reference validation is independent of the capture sequence.
        continue;
      }
      for (let captureIndex = 0; captureIndex < child.numUpvalues; captureIndex++) {
        const capture = proto.instructions[index + captureIndex + 1];
        if (!capture || capture.opcode !== Opcode.CAPTURE) {
          throw new BytecodeError(
            "capture",
            `${insn.mnemonic} in prototype ${proto.id} at pc ${insn.pc} requires ${child.numUpvalues} CAPTURE instruction(s)`,
          );
        }
        ownedCaptures.add(capture.pc);
      }
    }
    for (const child of proto.childProtoIds) {
      if (child >= prototypes.length) {
        throw new BytecodeError("proto-ref", `prototype ${proto.id} references missing child ${child}`);
      }
    }
    for (const insn of proto.instructions) {
      if (insn.opcode === Opcode.CAPTURE) {
        if (!ownedCaptures.has(insn.pc)) {
          throw new BytecodeError(
            "capture",
            `orphan CAPTURE instruction in prototype ${proto.id} at pc ${insn.pc}`,
          );
        }
        const type = insn.capture?.type;
        const source = insn.capture?.source ?? -1;
        if (type !== 0 && type !== 1 && type !== 2) {
          throw new BytecodeError("capture", `invalid CAPTURE kind ${type} in prototype ${proto.id} at pc ${insn.pc}`);
        }
        const limit = type === 2 ? proto.numUpvalues : proto.maxStackSize;
        if (source < 0 || source >= limit) {
          throw new BytecodeError(
            "capture",
            `CAPTURE in prototype ${proto.id} at pc ${insn.pc} references ${type === 2 ? "upvalue" : "register"} ${source} outside limit ${limit}`,
          );
        }
      }
      if (!profile.allowsOpcode(insn.opcode)) {
        throw new BytecodeError(
          "opcode-version",
          `opcode ${insn.mnemonic} in prototype ${proto.id} at pc ${insn.pc} is not valid for bytecode version ${profile.version}`,
        );
      }
      if (insn.jumpTarget !== undefined) {
        const target = insn.jumpTarget;
        if (target < 0 || target > proto.code.length) {
          throw new BytecodeError("jump", `prototype ${proto.id} pc ${insn.pc} jumps outside the function`);
        }
        if (target !== proto.code.length && !isInstructionStart(target)) {
          throw new BytecodeError(
            "jump-boundary",
            `prototype ${proto.id} pc ${insn.pc} jumps to pc ${target} inside an instruction's AUX word`,
          );
        }
      }
      if (insn.protoIndex !== undefined && insn.opcode === Opcode.NEWCLOSURE) {
        if (insn.protoIndex < 0 || insn.protoIndex >= proto.childProtoIds.length) {
          throw new BytecodeError("proto-ref", `prototype ${proto.id} pc ${insn.pc} child index is invalid`);
        }
      }
      // These opcodes directly consume an entry in the constant pool. Without
      // validation, missing entries become literal nil during reconstruction,
      // which silently changes the original program's meaning.
      if (hasDirectConstantOperand(insn.opcode)) {
        const index = insn.constantIndex;
        if (index === undefined || index < 0 || index >= proto.constants.length) {
          throw new BytecodeError(
            "constant-ref",
            `prototype ${proto.id} pc ${insn.pc} ${insn.mnemonic} references missing constant ${index}`,
          );
        }
        // Untyped loads need only the index check above. Do not box every
        // packed numeric LOADKX value merely to discard it during validation.
        if (insn.opcode === Opcode.LOADK || insn.opcode === Opcode.LOADKX) continue;
        const constant = proto.constants[index]!;
        if (insn.opcode === Opcode.GETIMPORT && constant.kind !== "import") {
          throw new BytecodeError(
            "constant-kind",
            `prototype ${proto.id} pc ${insn.pc} GETIMPORT requires an import constant, got ${constant.kind}`,
          );
        }
        if (insn.opcode === Opcode.JUMPXEQKN && constant.kind !== "number") {
          throw new BytecodeError(
            "constant-kind",
            `prototype ${proto.id} pc ${insn.pc} JUMPXEQKN requires a number constant, got ${constant.kind}`,
          );
        }
        if (hasStringKeyOperand(insn.opcode) && constant.kind !== "string") {
          throw new BytecodeError(
            "constant-kind",
            `prototype ${proto.id} pc ${insn.pc} ${insn.mnemonic} requires a string constant, got ${constant.kind}`,
          );
        }
        if (
          insn.opcode === Opcode.DUPTABLE &&
          constant.kind !== "table" &&
          constant.kind !== "tableWithConstants"
        ) {
          throw new BytecodeError(
            "constant-kind",
            `prototype ${proto.id} pc ${insn.pc} DUPTABLE requires a table constant, got ${constant.kind}`,
          );
        }
        if (insn.opcode === Opcode.DUPCLOSURE) {
          if (constant.kind !== "closure") {
            throw new BytecodeError(
              "constant-kind",
              `prototype ${proto.id} pc ${insn.pc} DUPCLOSURE expected a closure constant`,
            );
          }
          if (constant.protoId >= prototypes.length) {
            throw new BytecodeError(
              "proto-ref",
              `prototype ${proto.id} pc ${insn.pc} DUPCLOSURE references missing prototype ${constant.protoId}`,
            );
          }
        }
      }
    }
  }
}

// Check only operands that are actual constant-pool indices, not feedback
// slots, builtin function identifiers, or version-dependent AUX metadata.
function hasDirectConstantOperand(opcode: Opcode): boolean {
  switch (opcode) {
    case Opcode.LOADK:
    case Opcode.LOADKX:
    case Opcode.GETGLOBAL:
    case Opcode.SETGLOBAL:
    case Opcode.GETIMPORT:
    case Opcode.GETTABLEKS:
    case Opcode.SETTABLEKS:
    case Opcode.NAMECALL:
    case Opcode.GETUDATAKS:
    case Opcode.SETUDATAKS:
    case Opcode.NAMECALLUDATA:
    case Opcode.DUPTABLE:
    case Opcode.DUPCLOSURE:
    case Opcode.ADDK:
    case Opcode.SUBK:
    case Opcode.MULK:
    case Opcode.DIVK:
    case Opcode.MODK:
    case Opcode.POWK:
    case Opcode.IDIVK:
    case Opcode.ANDK:
    case Opcode.ORK:
    case Opcode.SUBRK:
    case Opcode.DIVRK:
    case Opcode.JUMPXEQKN:
    case Opcode.JUMPXEQKS:
      return true;
    default:
      return false;
  }
}

function hasStringKeyOperand(opcode: Opcode): boolean {
  switch (opcode) {
    case Opcode.GETGLOBAL:
    case Opcode.SETGLOBAL:
    case Opcode.GETTABLEKS:
    case Opcode.SETTABLEKS:
    case Opcode.NAMECALL:
    case Opcode.GETUDATAKS:
    case Opcode.SETUDATAKS:
    case Opcode.NAMECALLUDATA:
    case Opcode.JUMPXEQKS:
      return true;
    default:
      return false;
  }
}
