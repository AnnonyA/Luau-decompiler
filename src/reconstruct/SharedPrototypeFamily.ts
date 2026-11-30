import { CaptureType, Opcode } from "../decode/Opcode.js";
import type { BytecodeModule, Prototype } from "../decode/Prototype.js";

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
    const functions = new Set<number>();
    for (let index = 0; index < proto.instructions.length; index++) {
      const insn = proto.instructions[index]!;
      switch (insn.opcode) {
        case Opcode.NEWCLOSURE: {
          const child = module.prototypes[proto.childProtoIds[insn.d] ?? -1];
          const cap = proto.instructions[++index]?.capture;
          if (!child || cap?.type !== CaptureType.UPVAL || cap.source !== 0) return 0;
          const childSize = visit(child);
          if (!childSize) return 0;
          size = Math.min(4096, size + childSize);
          functions.add(insn.a);
          continue;
        }
        case Opcode.MOVE:
          if (functions.has(insn.b)) { functions.add(insn.a); continue; }
          break;
        case Opcode.CALL: case Opcode.CALLFB:
          if (insn.b !== 1 || insn.c !== 2 || !functions.has(insn.a)) return 0;
          break;
        case Opcode.GETUPVAL: case Opcode.LOADN: break;
        case Opcode.LOADK:
          if (proto.constants[insn.d]?.kind !== "number") return 0;
          break;
        case Opcode.SETUPVAL:
          if (functions.has(insn.a)) return 0;
          continue;
        case Opcode.ADDK: case Opcode.SUBK: case Opcode.MULK:
          if (functions.has(insn.b) || proto.constants[insn.c]?.kind !== "number") return 0;
          break;
        case Opcode.RETURN:
          if (insn.b !== 2 || functions.has(insn.a)) return 0;
          continue;
        default: return 0;
      }
      functions.delete(insn.a);
    }
    sizes.set(proto.id, size);
    ordered.push(proto);
    return size;
  };
  return visit(root) >= 4096 ? ordered : undefined;
}
