import type { DecodedInstruction } from "../decode/DecodedInstruction.js";
import { CaptureType, Opcode } from "../decode/Opcode.js";
import type { BytecodeModule, Prototype } from "../decode/Prototype.js";

/** A shuffled straight line can use ordinary JUMPs to continue at another
 * physical offset. Prove one complete acyclic execution path; do not accept
 * conditionals, skipped instructions, or interruptible JUMPBACK/JUMPX. */
function straightPath(proto: Prototype): readonly DecodedInstruction[] | undefined {
  const source = proto.instructions;
  if (!source.some(insn => insn.opcode === Opcode.JUMP)) return source;
  const byPc = new Map(source.map(insn => [insn.pc, insn]));
  const visited = new Set<number>();
  const ordered: DecodedInstruction[] = [];
  let insn: DecodedInstruction | undefined = source[0];
  while (insn && !visited.has(insn.pc)) {
    visited.add(insn.pc);
    if (insn.opcode === Opcode.JUMP) {
      insn = insn.jumpTarget === undefined ? undefined : byPc.get(insn.jumpTarget);
      continue;
    }
    if (insn.jumpTarget !== undefined) return undefined;
    ordered.push(insn);
    if (insn.opcode === Opcode.RETURN) return visited.size === source.length ? ordered : undefined;
    insn = byPc.get(insn.pc + insn.width);
  }
  return undefined;
}

/** O2 can retain a helper literal at every inline site. A chain of such
 * helpers has a small prototype DAG but an exponentially large source tree.
 * Accept straight-line, scalar functions whose only calls are to their own
 * children, all forwarding the same lexical upvalue. */
export function sharedPrototypeFamily(module: BytecodeModule, root: Prototype, mainCell?: number): Prototype[] | undefined {
  if (root.childProtoIds.length === 0) return;
  const ordered: Prototype[] = [];
  let hasConstantChild = false;
  const sizes = new Map<number, number>();
  const visit = (proto: Prototype): number => {
    const prior = sizes.get(proto.id);
    if (prior !== undefined) return prior;
    if (sizes.size >= 128 || proto.numParams || proto.isVararg || proto.numUpvalues !== 1) return 0;
    sizes.set(proto.id, 0);
    let size = 1;
    const instructions = straightPath(proto);
    if (!instructions) return 0;
    const functions = new Set<number>();
    const numericLiterals = new Set<number>();
    for (let index = 0; index < instructions.length; index++) {
      const insn = instructions[index]!;
      switch (insn.opcode) {
        case Opcode.NEWCLOSURE: case Opcode.DUPCLOSURE: {
          // A constant's identity is observable in general. Only the extra
          // closed numeric/non-escape proof below may admit this edge.
          const k = proto.constants[insn.d];
          const id = insn.opcode === Opcode.NEWCLOSURE ? proto.childProtoIds[insn.d]
            : k?.kind === 'closure' ? k.protoId : undefined;
          if (insn.opcode === Opcode.DUPCLOSURE) { if (mainCell === undefined) return 0; hasConstantChild = true; }
          const child = id === undefined ? undefined : module.prototypes[id];
          const capture = instructions[++index];
          const cap = capture?.capture;
          if (!child || capture?.pc !== insn.pc + insn.width ||
              cap?.type !== CaptureType.UPVAL || cap.source !== 0) return 0;
          const childSize = visit(child);
          if (!childSize) return 0;
          size = Math.min(4096, size + childSize);
          functions.add(insn.a);
          numericLiterals.delete(insn.a);
          continue;
        }
        case Opcode.MOVE:
          if (functions.has(insn.b)) {
            functions.add(insn.a);
            numericLiterals.delete(insn.a);
            continue;
          }
          if (numericLiterals.has(insn.b)) {
            numericLiterals.add(insn.a);
            functions.delete(insn.a);
            continue;
          }
          break;
        case Opcode.CALL: case Opcode.CALLFB:
          if (insn.b !== 1 || insn.c !== 2 || !functions.has(insn.a)) return 0;
          break;
        case Opcode.GETUPVAL: break;
        case Opcode.LOADK:
          if (proto.constants[insn.d]?.kind !== "number") return 0;
          // fall through: both accepted loads establish a numeric literal.
        case Opcode.LOADN:
          numericLiterals.add(insn.a);
          functions.delete(insn.a);
          continue;
        case Opcode.SETUPVAL:
          if (functions.has(insn.a)) return 0;
          continue;
        case Opcode.ADDK: case Opcode.SUBK: case Opcode.MULK:
          if (functions.has(insn.b) || proto.constants[insn.c]?.kind !== "number") return 0;
          break;
        case Opcode.ADD:
          // A constant operand split into LOAD + ADD has the same non-escape
          // evidence as ADDK. This admits the factory only; the arithmetic
          // instruction and evaluation order are not rewritten.
          if (functions.has(insn.b) || !numericLiterals.has(insn.c)) return 0;
          break;
        case Opcode.RETURN:
          if (insn.b !== 2 || functions.has(insn.a)) return 0;
          continue;
        default: return 0;
      }
      functions.delete(insn.a);
      numericLiterals.delete(insn.a);
    }
    sizes.set(proto.id, size);
    ordered.push(proto);
    return size;
  };
  if (visit(root) < 4096) return;
  if (hasConstantChild && (mainCell === undefined || !privateNumericGraph(module, ordered, mainCell))) return;
  return ordered;
}

/** Every entry into a mixed NEW/DUP family must close over the same numeric
 * root cell, and no member may be handed to arbitrary code. Thus replaying a
 * constant as a fresh private callable cannot expose closure identity, even
 * through an arithmetic metamethod. Leave open calls and uncertain flow alone. */
function privateNumericGraph(module: BytecodeModule, members: readonly Prototype[], cell: number): boolean {
  const main = module.prototypes[module.mainProtoId];
  if (!main || module.prototypes.length > 256 || main.instructions.length > 4096) return false;
  const ids = new Set(members.map(p => p.id));
  // Do not admit stray incoming lexical or constant paths (including a
  // constant loaded as a value rather than by the intended closure opcode).
  let budget = 65_536;
  for (const p of module.prototypes) if (!ids.has(p.id)) {
    budget -= p.constants.length + p.childProtoIds.length;
    if (budget < 0 || p !== main && p.childProtoIds.some(id => ids.has(id)) ||
        p.constants.some(k => k.kind === 'closure' && ids.has(k.protoId))) return false;
  }
  for (const p of members) {
    const numbers = new Set<number>();
    const body = straightPath(p);
    if (!body || (budget -= body.length) < 0) return false;
    for (const i of body) {
      // The first pass already proved that the only calls are to these
      // private, parameterless members. Establish their numeric contract.
      switch (i.opcode) {
        case Opcode.GETUPVAL:
          if (i.b !== 0) return false;
          numbers.add(i.a); break;
        case Opcode.LOADK: case Opcode.LOADN:
        case Opcode.CALL: case Opcode.CALLFB: numbers.add(i.a); break;
        case Opcode.ADDK: case Opcode.SUBK: case Opcode.MULK:
        case Opcode.ADD:
          if (!numbers.has(i.b) || i.opcode === Opcode.ADD && !numbers.has(i.c)) return false;
          numbers.add(i.a); break;
        case Opcode.MOVE:
          if (numbers.has(i.b)) numbers.add(i.a); else numbers.delete(i.a);
          break;
        case Opcode.NEWCLOSURE: case Opcode.DUPCLOSURE: numbers.delete(i.a); break;
        case Opcode.CAPTURE: break;
        case Opcode.SETUPVAL: case Opcode.RETURN:
          if (!numbers.has(i.a) || i.opcode === Opcode.SETUPVAL && i.b !== 0) return false;
          break;
        default: return false;
      }
    }
  }
  const funcs = new Set<number>();
  let numeric = false, first = false, closed = false;
  for (const [index, i] of main.instructions.entries()) {
    // Even a skip in the prefix could bypass the alleged initializer.
    // Keep this proof to simple straight-line root programs; e.g. the
    // CALL fallback after a FASTCALL can have a different reaching value.
    if (!first) switch (i.opcode) {
      case Opcode.PREPVARARGS: case Opcode.LOADNIL: case Opcode.LOADN: case Opcode.LOADK:
      case Opcode.MOVE: case Opcode.GETIMPORT: case Opcode.GETGLOBAL: case Opcode.CALL: case Opcode.CALLFB:
      case Opcode.NEWCLOSURE: case Opcode.DUPCLOSURE: case Opcode.CAPTURE: case Opcode.CLOSEUPVALS: break;
      default: return false;
    }
    if (i.jumpTarget !== undefined) return false;
    const birth = i.opcode === Opcode.NEWCLOSURE && ids.has(main.childProtoIds[i.d] ?? -1);
    if (birth) {
      const next = main.instructions[index+1];
      if (!numeric || closed || i.a === cell || next?.pc !== i.pc + i.width ||
          next.capture?.type !== CaptureType.REF || next.capture.source !== cell) return false;
      first = true;
      funcs.add(i.a);
      continue;
    }
    if (i.capture?.type === CaptureType.REF && i.capture.source === cell) {
      const prev = main.instructions[index-1];
      if (prev?.opcode !== Opcode.NEWCLOSURE || !ids.has(main.childProtoIds[prev.d] ?? -1)) return false;
    }
    if (first) {
      if (i.capture && i.capture.type !== CaptureType.UPVAL && funcs.has(i.capture.source)) return false;
      // The root may print the scalar results, never pass a member as data
      // or store it into a reachable object. Reject implicit open reads.
      if (i.call?.argumentCount === 'multret' || i.call?.resultCount === 'multret') return false;
      switch (i.opcode) {
        case Opcode.CALL: case Opcode.CALLFB:
          if (funcs.has(i.a) && (i.b !== 1 || i.c !== 2) ||
              i.uses.some(r => r !== i.a && funcs.has(r))) return false;
          break;
        case Opcode.MOVE: break;
        case Opcode.LOADN: case Opcode.LOADK: case Opcode.GETIMPORT: case Opcode.GETGLOBAL:
        case Opcode.ADDK: case Opcode.SUBK: case Opcode.MULK: case Opcode.CAPTURE:
        case Opcode.CLOSEUPVALS: case Opcode.RETURN:
          if ((i.opcode === Opcode.RETURN && !i.b) || i.uses.some(r => funcs.has(r))) return false;
          break;
        default: return false;
      }
    }
    const moved = i.opcode === Opcode.MOVE && funcs.has(i.b);
    if (i.defs.includes(cell) || i.call?.resultCount === 'multret' && i.a <= cell ||
        i.opcode === Opcode.GETVARARGS && !i.b && i.a <= cell) {
      numeric = i.opcode === Opcode.LOADN || i.opcode === Opcode.LOADK && main.constants[i.d]?.kind === 'number' ||
        numeric && i.b === cell && (i.opcode === Opcode.MOVE ||
        (i.opcode === Opcode.ADDK || i.opcode === Opcode.SUBK || i.opcode === Opcode.MULK) && main.constants[i.c]?.kind === 'number');
      if (first && !numeric) return false;
    }
    for (const r of i.defs) funcs.delete(r);
    if (moved) funcs.add(i.a);
    if (first && i.opcode === Opcode.CLOSEUPVALS && i.a <= cell) closed = true;
  }
  return first;
}
