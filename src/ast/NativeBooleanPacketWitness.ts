import type { CallExpression, LocalDeclaration } from "./Ast.js";
import { Opcode } from "../decode/Opcode.js";
import { lineAt, type BytecodeModule } from "../decode/Prototype.js";

/** A synthesized boolean local can lack a scalar definition: its slot is
 * written twice across the comparison diamond. For a closed direct call,
 * prove the slot is an unnamed final argument before erasing that local. */
export function nativeBooleanPacketWitness(raw: BytecodeModule | undefined) {
  const indices = new Map<number, {byPc: Map<number, number>; incoming: Map<number, number[]>}>();
  return (call: CallExpression, rawCallPc: number, arg: number, decl: LocalDeclaration): boolean => {
    const id = call.evaluation?.ownerProtoId;
    const p = id === undefined ? undefined : raw?.prototypes[id];
    const test = decl.values[0];
    if (!p || test?.kind !== "binary") return false;
    if (test.nativeReadOrder && (test.op === "==" || test.op === "~=")) return false;
    const branch = test.op === "==" ? Opcode.JUMPIFEQ : test.op === "~=" ? Opcode.JUMPIFNOTEQ :
      test.op === "<" || test.op === ">" ? Opcode.JUMPIFLT :
      test.op === "<=" || test.op === ">=" ? Opcode.JUMPIFLE : undefined;
    if (branch === undefined) return false;
    let index = indices.get(p.id);
    if (!index) {
      index = {byPc: new Map(), incoming: new Map()};
      p.instructions.forEach((i, n) => {
        index!.byPc.set(i.pc, n);
        if (i.jumpTarget === undefined) return;
        const from = index!.incoming.get(i.jumpTarget) ?? [];
        from.push(i.pc);
        index!.incoming.set(i.jumpTarget, from);
      });
      indices.set(p.id, index);
    }
    const at = index.byPc.get(rawCallPc);
    if (at === undefined) return false;
    const invoke = p.instructions[at]!;
    if ((invoke.opcode !== Opcode.CALL && invoke.opcode !== Opcode.CALLFB) ||
        (call.open ? invoke.b !== 0 || arg >= call.args.length - 1
          : invoke.call?.argumentCount !== call.args.length)) return false;
    const slot = invoke.a + 1 + arg, line = lineAt(p, invoke.pc);
    if (line === undefined) return false;
    for (let j = at - 1; j >= Math.max(2, at - 96); j--) {
      const yes = p.instructions[j]!;
      if (!yes.defs.includes(slot)) continue;
      const no = p.instructions[j - 1]!, compare = p.instructions[j - 2]!;
      const incoming = index.incoming.get(yes.pc);
      if (yes.opcode !== Opcode.LOADB || yes.a !== slot || yes.b !== 1 || yes.c !== 0 ||
          no.opcode !== Opcode.LOADB || no.a !== slot || no.b !== 0 || no.c !== 1 ||
          compare.opcode !== branch ||
          compare.jumpTarget !== yes.pc || !incoming || incoming.length !== 1 || incoming[0] !== compare.pc ||
          index.incoming.has(no.pc) || lineAt(p, compare.pc) !== line || lineAt(p, yes.pc) !== line ||
          p.locals.some(l => l.register === slot && l.startPc <= invoke.pc && l.endPc > compare.pc)) return false;
      return true;
    }
    return false;
  };
}
