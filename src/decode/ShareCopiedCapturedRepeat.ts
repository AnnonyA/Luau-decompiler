import { buildControlFlowGraph } from "../cfg/ControlFlowGraph.js";
import { decodeCodeStream, type DecodedInstruction } from "./DecodedInstruction.js";
import { encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

const next = (i: DecodedInstruction) => i.pc + i.width;

/** A copied captured update/test can hide a retry from the loop analysis.
 * Share the recurring packet only when the first packet performs identical
 * reads, arithmetic and writes, then takes the same exit or retry. */
export function shareCopiedCapturedRepeat(p: Prototype): Prototype {
  const ops = p.instructions;
  if (p.locals.length || p.feedback.length || ops.length > 384 || !ops.some(i => i.opcode === Opcode.SETUPVAL) ||
      ops.filter(i => i.opcode === Opcode.JUMPXEQKN).length < 2) return p;
  const at = new Map(ops.map(i => [i.pc,i]));
  const cfg = buildControlFlowGraph(p);
  const guarded = (pc: number) => ops.some(i => i.jumpTarget !== undefined &&
    (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT) &&
    i.pc <= pc && pc <= i.jumpTarget);

  function skip(pc: number): DecodedInstruction | undefined {
    for (let n=0;n<8;n++) {
      const i = at.get(pc);
      if (!i) return;
      if ((i.opcode === Opcode.JUMP || i.opcode === Opcode.JUMPX) && i.jumpTarget !== undefined) pc = i.jumpTarget;
      else if (i.opcode === Opcode.NOP) pc = next(i);
      else return i;
    }
  }
  function packet(pc: number) {
    const steps: DecodedInstruction[] = [];
    for (const opcode of [Opcode.GETUPVAL,Opcode.MULK,Opcode.MODK,Opcode.SETUPVAL,Opcode.GETUPVAL,Opcode.JUMPXEQKN]) {
      const i = skip(pc);
      if (i?.opcode !== opcode || guarded(i.pc)) return;
      steps.push(i); pc = next(i);
    }
    const [entry,mul,mod,store,read,test] = steps;
    if (!entry || !mul || !mod || !store || !read || !test || mul.b !== entry.a ||
        mod.b !== mul.a || store.a !== mod.a || store.b !== entry.b || read.b !== store.b ||
        test.a !== read.a || test.jumpTarget === undefined) return;
    return {entry,mul,test,write:steps.slice(0,-1)};
  }

  for (const head of cfg.blocks) {
    const select = head.instructions.at(-1);
    if (head.unreachable || !select || (select.opcode !== Opcode.JUMPIF && select.opcode !== Opcode.JUMPIFNOT) ||
        select.jumpTarget === undefined || guarded(select.pc)) continue;
    const cold = packet(next(select)), hot = packet(select.jumpTarget);
    if (!cold || !hot || cold.test.pc === hot.test.pc || cold.test.aux !== hot.test.aux ||
        cold.test.a !== hot.test.a || cold.write.some((i,n) => i.rawWord !== hot.write[n]!.rawWord)) continue;
    const leave = skip(hot.test.jumpTarget!);
    const retry = skip(next(hot.test));
    if (!leave || !retry || leave.pc !== skip(cold.test.jumpTarget!)?.pc ||
        retry.pc !== skip(next(cold.test))?.pc || retry.rawWord !== hot.entry.rawWord ||
        skip(next(retry))?.pc !== hot.mul.pc || hot.write.some(i => i.pc === leave.pc) ||
        cold.write.some(i => i.pc === leave.pc)) continue;
    const offset = select.jumpTarget - select.pc - 1;
    if (offset < -32768 || offset > 32767) continue;
    const code = p.code.slice(); code[select.pc] = encodeAd(Opcode.JUMP,0,offset);
    const origins = new Map(ops.map(i => [i.pc,i.originalPc ?? i.pc]));
    const instructions = decodeCodeStream(code,p.constants.length).map(i => ({...i,originalPc:origins.get(i.pc)}));
    return {...p,code,instructions};
  }
  return p;
}
