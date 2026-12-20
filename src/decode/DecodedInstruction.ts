import {
  CaptureType,
  InstructionFormat,
  Opcode,
  insnA,
  insnB,
  insnC,
  insnD,
  insnE,
  isFastCall,
  jumpTarget,
  opcodeDescriptor,
  opcodeName,
} from "./Opcode.js";

export interface RegisterUse {
  register: number;
  role: "use" | "def" | "use-def";
}

export interface CallOperands {
  functionRegister: number;
  argumentBase: number;
  argumentCount: number | "multret";
  resultCount: number | "multret";
}

export interface CaptureInfo {
  type: CaptureType;
  source: number;
}

export interface DecodedInstruction {
  pc: number;
  /** Original input PC when this instruction belongs to normalized reconstruction IR. */
  originalPc?: number;
  rawWord: number;
  width: number;
  opcode: Opcode;
  mnemonic: string;
  format: InstructionFormat;
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  aux?: number;
  defs: number[];
  uses: number[];
  jumpTarget?: number;
  constantIndex?: number;
  protoIndex?: number;
  call?: CallOperands;
  capture?: CaptureInfo;
  builtinId?: number;
}

// Effects are populated before the instruction leaves the decoder.
type PendingEffects = Omit<DecodedInstruction, "defs" | "uses"> &
  Partial<Pick<DecodedInstruction, "defs" | "uses">>;

export function decodeInstructionWord(
  words: Uint32Array,
  pc: number,
  _constantCount: number,
): DecodedInstruction {
  if (pc < 0 || pc >= words.length) {
    throw new Error(`instruction pc ${pc} is outside the code stream`);
  }
  const rawWord = words[pc]!;
  const opcode = (rawWord & 0xff) as Opcode;
  const descriptor = opcodeDescriptor(opcode);
  const width = descriptor?.hasAux ? 2 : 1;
  if (pc + width > words.length) {
    throw new Error(`opcode ${opcodeName(opcode)} at pc ${pc} needs ${width} words, ${words.length - pc} remain`);
  }
  const aux = width === 2 ? words[pc + 1] : undefined;
  const insn: PendingEffects = {
    pc,
    rawWord,
    width,
    opcode,
    mnemonic: descriptor?.name ?? opcodeName(opcode),
    format: descriptor?.format ?? InstructionFormat.ABC,
    a: insnA(rawWord),
    b: insnB(rawWord),
    c: insnC(rawWord),
    d: insnD(rawWord),
    e: insnE(rawWord),
    aux,
    defs: undefined,
    uses: undefined,
    jumpTarget: jumpTarget(rawWord, pc),
  };
  annotateEffects(insn);
  // Allocate an empty list only if annotation supplied none. Each returned
  // instruction still owns both lists, including the empty ones.
  insn.defs ??= [];
  insn.uses ??= [];
  return insn as DecodedInstruction;
}

function annotateEffects(insn: PendingEffects): void {
  const { opcode, a, b, c, d, aux } = insn;
  switch (opcode) {
    case Opcode.LOADNIL:
    case Opcode.LOADB:
    case Opcode.LOADN:
      insn.defs = [a];
      break;
    case Opcode.LOADK:
      insn.defs = [a];
      insn.constantIndex = d;
      break;
    case Opcode.LOADKX:
      insn.defs = [a];
      insn.constantIndex = aux;
      break;
    case Opcode.MOVE:
      insn.defs = [a];
      insn.uses = [b];
      break;
    case Opcode.GETGLOBAL:
      insn.defs = [a];
      insn.constantIndex = aux;
      break;
    case Opcode.SETGLOBAL:
      insn.uses = [a];
      insn.constantIndex = aux;
      break;
    case Opcode.GETUPVAL:
      insn.defs = [a];
      break;
    case Opcode.SETUPVAL:
      insn.uses = [a];
      break;
    case Opcode.GETIMPORT:
      insn.defs = [a];
      insn.constantIndex = d;
      break;
    case Opcode.GETTABLE:
      insn.defs = [a];
      insn.uses = [b, c];
      break;
    case Opcode.SETTABLE:
      insn.uses = [a, b, c];
      break;
    case Opcode.GETTABLEKS:
    case Opcode.GETUDATAKS:
      insn.defs = [a];
      insn.uses = [b];
      insn.constantIndex = opcode === Opcode.GETUDATAKS && aux !== undefined ? aux & 0xffff : aux;
      break;
    case Opcode.SETTABLEKS:
    case Opcode.SETUDATAKS:
      insn.uses = [a, b];
      insn.constantIndex = opcode === Opcode.SETUDATAKS && aux !== undefined ? aux & 0xffff : aux;
      break;
    case Opcode.GETTABLEN:
      insn.defs = [a];
      insn.uses = [b];
      break;
    case Opcode.SETTABLEN:
      insn.uses = [a, b];
      break;
    case Opcode.NEWCLOSURE:
      insn.defs = [a];
      insn.protoIndex = d;
      break;
    case Opcode.DUPCLOSURE:
      insn.defs = [a];
      insn.constantIndex = d;
      break;
    case Opcode.NAMECALL:
    case Opcode.NAMECALLUDATA:
      insn.defs = [a, a + 1];
      insn.uses = [b];
      insn.constantIndex = opcode === Opcode.NAMECALLUDATA && aux !== undefined ? aux & 0xffff : aux;
      break;
    case Opcode.CALL:
    case Opcode.CALLFB:
      insn.call = {
        functionRegister: a,
        argumentBase: a + 1,
        argumentCount: b === 0 ? "multret" : b - 1,
        resultCount: c === 0 ? "multret" : c - 1,
      };
      insn.uses = collectRange(a, b === 0 ? a + 1 : a + (b - 1));
      // C = 1 discards results; C = 0 leaves an open result pack.
      insn.defs = c === 0 ? [a] : c === 1 ? [] : collectRange(a, a + c - 2);
      if (opcode === Opcode.CALLFB) {
        insn.constantIndex = aux;
      }
      break;
    case Opcode.RETURN:
      // B = 1 returns no values, B = 2 returns R[A], and B = 0
      // returns an open pack. Do not invent a register use for return().
      insn.uses = b === 0 ? [a] : b === 1 ? [] : collectRange(a, a + b - 2);
      break;
    case Opcode.JUMPIF:
    case Opcode.JUMPIFNOT:
      insn.uses = [a];
      break;
    case Opcode.JUMPIFEQ:
    case Opcode.JUMPIFLE:
    case Opcode.JUMPIFLT:
    case Opcode.JUMPIFNOTEQ:
    case Opcode.JUMPIFNOTLE:
    case Opcode.JUMPIFNOTLT:
      insn.uses = [a, aux ?? 0];
      break;
    case Opcode.JUMPXEQKNIL:
    case Opcode.JUMPXEQKB:
      insn.uses = [a];
      break;
    case Opcode.JUMPXEQKN:
    case Opcode.JUMPXEQKS:
      insn.uses = [a];
      insn.constantIndex = aux !== undefined ? aux & 0xffffff : undefined;
      break;
    case Opcode.ADD:
    case Opcode.SUB:
    case Opcode.MUL:
    case Opcode.DIV:
    case Opcode.MOD:
    case Opcode.POW:
    case Opcode.IDIV:
    case Opcode.AND:
    case Opcode.OR:
      insn.defs = [a];
      insn.uses = [b, c];
      break;
    case Opcode.ADDK:
    case Opcode.SUBK:
    case Opcode.MULK:
    case Opcode.DIVK:
    case Opcode.MODK:
    case Opcode.POWK:
    case Opcode.IDIVK:
    case Opcode.ANDK:
    case Opcode.ORK:
      insn.defs = [a];
      insn.uses = [b];
      insn.constantIndex = c;
      break;
    case Opcode.SUBRK:
    case Opcode.DIVRK:
      insn.defs = [a];
      insn.uses = [c];
      insn.constantIndex = b;
      break;
    case Opcode.CONCAT:
      insn.defs = [a];
      insn.uses = collectRange(b, c);
      break;
    case Opcode.NOT:
    case Opcode.MINUS:
    case Opcode.LENGTH:
      insn.defs = [a];
      insn.uses = [b];
      break;
    case Opcode.NEWTABLE:
      insn.defs = [a];
      break;
    case Opcode.DUPTABLE:
      insn.defs = [a];
      insn.constantIndex = d;
      break;
    case Opcode.SETLIST:
      insn.uses = c === 0 ? [a, b] : collectListUses(a, b, b + c - 2);
      break;
    case Opcode.FORNPREP:
    case Opcode.FORNLOOP:
      insn.uses = [a, a + 1, a + 2];
      insn.defs = [a + 2];
      break;
    case Opcode.FORGPREP:
    case Opcode.FORGPREP_INEXT:
    case Opcode.FORGPREP_NEXT:
      insn.uses = [a, a + 1, a + 2];
      break;
    case Opcode.FORGLOOP: {
      const count = aux !== undefined ? aux & 0xff : 2;
      insn.uses = [a, a + 1, a + 2];
      insn.defs = [a + 2, ...collectRange(a + 3, a + 2 + count)];
      break;
    }
    case Opcode.GETVARARGS:
      // B = 1 requests no values and writes no registers.
      insn.defs = b === 0 ? [a] : b === 1 ? [] : collectRange(a, a + b - 2);
      break;
    case Opcode.CAPTURE:
      insn.capture = { type: a as CaptureType, source: b };
      if (a === CaptureType.VAL || a === CaptureType.REF) {
        insn.uses = [b];
      }
      break;
    case Opcode.FASTCALL:
    case Opcode.FASTCALL1:
    case Opcode.FASTCALL2:
    case Opcode.FASTCALL2K:
    case Opcode.FASTCALL3:
    case Opcode.FASTPCALL:
      insn.builtinId = a;
      if (opcode === Opcode.FASTCALL1) {
        insn.uses = [b];
      } else if (opcode === Opcode.FASTCALL2) {
        insn.uses = [b, aux !== undefined ? aux & 0xff : 0];
      } else if (opcode === Opcode.FASTCALL2K) {
        insn.uses = [b];
        insn.constantIndex = aux;
      } else if (opcode === Opcode.FASTCALL3) {
        const r2 = aux !== undefined ? aux & 0xff : 0;
        const r3 = aux !== undefined ? (aux >>> 8) & 0xff : 0;
        insn.uses = [b, r2, r3];
      }
      break;
    case Opcode.CONSTRUCT:
      // Bytecode.h / lvmexecute.cpp: AUX is a feedback template slot, not
      // a constant index; R[A] receives an object or its fallback table.
      insn.defs = [a];
      insn.uses = [b];
      break;
    case Opcode.FINCONSTRUCT:
      // The successful path takes its result arity/base from the following
      // CALL. Its local operand is the constructed object in R[A].
      insn.uses = [a];
      break;
    case Opcode.NEWCLASS:
      insn.defs = [a];
      insn.constantIndex = aux;
      if (b !== 0xff) {
        insn.uses = [b];
      }
      break;
    case Opcode.NEWCLASSMEMBER:
      insn.uses = [a, c];
      insn.constantIndex = aux;
      break;
    case Opcode.CMPPROTO:
      insn.uses = [a];
      insn.protoIndex = aux;
      break;
    default:
      break;
  }
}

/** Preserve the existing conservative base register even for an empty list.
 * Build the final effects once rather than allocating and spreading ranges. */
function collectListUses(table: number, first: number, last: number): number[] {
  const uses = [table, first];
  for (let register = first + 1; register <= last; register++) uses.push(register);
  return uses;
}

function collectRange(from: number, to: number): number[] {
  if (to < from) {
    return [from];
  }
  const registers: number[] = [];
  for (let register = from; register <= to; register++) {
    registers.push(register);
  }
  return registers;
}

export function decodeCodeStream(words: Uint32Array, constantCount: number): DecodedInstruction[] {
  const instructions: DecodedInstruction[] = [];
  let pc = 0;
  let openBase: number | undefined;
  let genericPreps: DecodedInstruction[] | undefined;
  let genericLoops: Map<number, DecodedInstruction> | undefined;
  while (pc < words.length) {
    const insn = decodeInstructionWord(words, pc, constantCount);
    if (openBase !== undefined) {
      // Open consumers also read every fixed slot before their dynamic
      // tail. Those uses keep conditional arguments/fields/returns in SSA.
      if (insn.opcode === Opcode.SETLIST && insn.c === 0 && openBase >= insn.b) {
        insn.uses = collectListUses(insn.a, insn.b, openBase);
      } else if ((insn.call?.argumentCount === "multret" ||
          (insn.opcode === Opcode.RETURN && insn.b === 0)) && openBase >= insn.a) {
        insn.uses = collectRange(insn.a, openBase);
      }
    }
    if (insn.call) {
      openBase = insn.call.resultCount === "multret" ? insn.a : undefined;
    } else if (insn.opcode === Opcode.GETVARARGS && insn.b === 0) {
      openBase = insn.a;
    } else if (insn.opcode === Opcode.SETLIST || insn.opcode === Opcode.RETURN ||
        (insn.jumpTarget !== undefined && !isFastCall(insn.opcode))) {
      // Do not infer a top across control-flow joins. FASTCALL fallback
      // setup may sit between an open producer and its consuming call.
      openBase = undefined;
    }
    // Record only actual generic-loop endpoints as they are decoded.
    // Ordinary straight-line streams need neither an index nor extra scans.
    switch (insn.opcode) {
      case Opcode.FORGPREP: case Opcode.FORGPREP_INEXT: case Opcode.FORGPREP_NEXT:
        (genericPreps ??= []).push(insn);
        break;
      case Opcode.FORGLOOP:
        (genericLoops ??= new Map()).set(insn.pc, insn);
        break;
    }
    instructions.push(insn);
    pc += insn.width;
  }
  // FORGPREP always transfers to its FORGLOOP, which assigns the loop
  // variables before the body runs. Recording that on the preparation makes
  // whatever those registers held earlier dead at loop entry; otherwise the
  // stale value looks live into the body and is merged with unrelated code.
  if (genericLoops && genericPreps) for (const insn of genericPreps) {
    const loop = insn.jumpTarget === undefined ? undefined : genericLoops.get(insn.jumpTarget);
    if (loop && loop.a === insn.a) insn.defs = loop.defs.filter((register) => register >= loop.a + 3);
  }
  return instructions;
}
