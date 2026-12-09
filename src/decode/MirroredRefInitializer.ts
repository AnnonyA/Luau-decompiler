import { decodeCodeStream } from "./DecodedInstruction.js";
import { successors } from "./InstructionEdges.js";
import { CaptureType, encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

/** Two guarded copies can initialize and capture the same open cell.
 * Retain the outer selector and its scratch write, but let both private
 * inner gates enter the same initializer and allocation. */
export function shareMirroredRefInitializer(proto: Prototype): Prototype {
  const ops = proto.instructions;
  if (proto.locals.length || proto.feedback.length || ops.length > 1400 ||
      !ops.some(i => i.capture?.type === CaptureType.REF)) return proto;
  const byPc = new Map(ops.map((i, n) => [i.pc,n]));
  const at = (pc: number | undefined) => pc === undefined ? undefined : ops[byPc.get(pc) ?? -1];
  const next = (pc: number) => ops[(byPc.get(pc) ?? -2) + 1];
  const incoming = new Map<number, Set<number>>();
  for (let n = 0; n < ops.length; n++) {
    const op = ops[n]!;
    const destinations = new Set(successors(op, ops[n+1]?.pc));
    if (isFastCall(op.opcode) && op.jumpTarget !== undefined) destinations.add(op.jumpTarget);
    for (const pc of destinations) {
      const predecessors = incoming.get(pc) ?? new Set<number>();
      predecessors.add(op.pc);
      incoming.set(pc, predecessors);
    }
  }
  const unique = (pc:number, from:number) => incoming.get(pc)?.size === 1 && incoming.get(pc)?.has(from);
  const protectedPc = (pc: number) => ops.some(i => i.jumpTarget !== undefined && i.pc <= pc && pc <= i.jumpTarget &&
    (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT));
  for (let n = 0; n + 6 < ops.length; n++) {
    const [select, scratch, gate, move, makeA, capA, joinA] = ops.slice(n,n+7);
    if (!select || !scratch || !gate || !move || !makeA || !capA || !joinA ||
        (select.opcode !== Opcode.JUMPIF && select.opcode !== Opcode.JUMPIFNOT) || scratch.opcode !== Opcode.LOADK ||
        scratch.a === select.a || gate.opcode !== select.opcode || gate.a !== select.a ||
        move.opcode !== Opcode.MOVE || move.b !== scratch.a || move.a === scratch.a ||
        makeA.opcode !== Opcode.NEWCLOSURE || makeA.a === move.a || capA.capture?.type !== CaptureType.REF ||
        capA.capture.source !== move.a || joinA.opcode !== Opcode.JUMP || joinA.jumpTarget === undefined) continue;
    const alternate = at(select.jumpTarget), literal = at(gate.jumpTarget);
    if (!alternate || !literal || alternate.pc <= gate.pc || literal.pc <= move.pc || alternate === literal ||
        alternate.opcode !== select.opcode || alternate.a !== select.a || alternate.jumpTarget !== literal.pc ||
        literal.opcode !== Opcode.LOADK || literal.constantIndex !== scratch.constantIndex || literal.a !== move.a ||
        !unique(scratch.pc,select.pc) || !unique(gate.pc,scratch.pc) || !unique(alternate.pc,select.pc)) continue;
    const value = proto.constants[literal.constantIndex ?? -1];
    if (!value || !["nil","boolean","number","string"].includes(value.kind)) continue;
    const makeB = next(literal.pc), capB = makeB && next(makeB.pc), joinB = capB && next(capB.pc);
    if (!makeB || !capB || !joinB || makeB.rawWord !== makeA.rawWord || capB.rawWord !== capA.rawWord ||
        joinB.opcode !== Opcode.JUMP || joinB.jumpTarget !== joinA.jumpTarget ||
        [select,scratch,gate,move,makeA,capA,joinA,alternate,literal,makeB,capB,joinB].some(i=>protectedPc(i.pc))) continue;
    const left = literal.pc - gate.pc - 1, right = literal.pc - alternate.pc - 1;
    if (left < -32768 || left > 32767 || right < -32768 || right > 32767) continue;
    const code = proto.code.slice();
    code[gate.pc] = encodeAd(Opcode.JUMP,0,left);
    code[alternate.pc] = encodeAd(Opcode.JUMP,0,right);
    const instructions = decodeCodeStream(code,proto.constants.length);
    for (const [i,op] of instructions.entries()) op.originalPc = ops[i]!.originalPc ?? op.pc;
    return {...proto,code,instructions};
  }
  return proto;
}
