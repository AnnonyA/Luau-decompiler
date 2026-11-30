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
 * Accept straight-line, scalar functions whose only calls are to freshly
 * created children, all forwarding the same lexical upvalue. */
export function sharedPrototypeFamily(module: BytecodeModule, root: Prototype): Prototype[] | undefined {
  if (root.childProtoIds.length === 0) return;
  const ordered: Prototype[] = [];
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
        case Opcode.NEWCLOSURE: {
          const child = module.prototypes[proto.childProtoIds[insn.d] ?? -1];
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
  return visit(root) >= 4096 ? ordered : undefined;
}
