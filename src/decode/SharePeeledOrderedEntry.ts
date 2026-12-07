import { buildControlFlowGraph } from "../cfg/ControlFlowGraph.js";
import { findCyclicComponents } from "../cfg/Cycles.js";
import { decodeCodeStream } from "./DecodedInstruction.js";
import { CaptureType, encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

const ordered = (opcode: Opcode) => opcode === Opcode.JUMPIFLT || opcode === Opcode.JUMPIFLE ||
  opcode === Opcode.JUMPIFNOTLT || opcode === Opcode.JUMPIFNOTLE;
const truth = (opcode: Opcode) => opcode === Opcode.JUMPIF || opcode === Opcode.JUMPIFNOT;

/** A shortcut may run a copy of the first comparison without entering the
 * real short-circuit loop header. Keep the test (including metamethods), all
 * preceding effects, and both successors; change only the selector's edge. */
export function sharePeeledOrderedEntry(proto: Prototype): Prototype {
  const ops = proto.instructions;
  if (proto.locals.length || proto.feedback.length || ops.length > 4096 ||
      !ops.some(i=>ordered(i.opcode)) || !ops.some(i=>truth(i.opcode))) return proto;
  const cfg = buildControlFlowGraph(proto);
  const cycles = findCyclicComponents(cfg);
  if (!cycles.length) return proto;
  const cyclic = new Set(cycles.flat());
  const at = new Map(ops.map(i=>[i.pc,i]));
  const refs = new Set(ops.flatMap(i=>i.capture?.type===CaptureType.REF?[i.capture.source]:[]));
  const pinned = new Set<number>();
  for (const op of ops) {
    if (op.jumpTarget===undefined || !(isFastCall(op.opcode) || op.opcode===Opcode.FINCONSTRUCT ||
        op.opcode===Opcode.LOADB)) continue;
    for (let pc=op.pc;pc<=op.jumpTarget;pc++) pinned.add(pc);
  }
  function through(start: number | undefined) {
    let pc=start;
    for (let n=0;pc!==undefined&&n<8;n++) {
      const op=at.get(pc);
      if (!op || pinned.has(pc)) return;
      if (op.opcode===Opcode.JUMP) pc=op.jumpTarget;
      else if (op.opcode===Opcode.NOP) pc+=op.width;
      else return op;
    }
  }
  function packet(start: number) {
    const prefix:number[]=[];
    let pc=start;
    for (let n=0;n<4;n++) {
      const op=through(pc);
      if (!op) return;
      if (ordered(op.opcode)) return {prefix,op};
      if (op.opcode!==Opcode.LOADN || refs.has(op.a)) return;
      prefix.push(op.rawWord);
      pc=op.pc+op.width;
    }
  }

  let attempts=0;
  for (const block of cfg.blocks) {
    const gate=block.instructions.at(-1);
    if (block.unreachable || cyclic.has(block.id) || !gate || !truth(gate.opcode) ||
        pinned.has(gate.pc) || gate.jumpTarget===undefined) continue;
    if (++attempts>128) break;
    const starts=[gate.pc+gate.width,gate.jumpTarget];
    const a=packet(starts[0]!),b=packet(starts[1]!);
    if (!a || !b || !a.prefix.length || a.prefix.length!==b.prefix.length ||
        a.prefix.some((word,i)=>word!==b.prefix[i]) || a.op===b.op ||
        a.op.opcode!==b.op.opcode || a.op.a!==b.op.a || a.op.aux!==b.op.aux ||
        a.op.jumpTarget===undefined || b.op.jumpTarget===undefined ||
        pinned.has(a.op.pc+1) || pinned.has(b.op.pc+1)) continue;
    const taken=through(a.op.jumpTarget), skipped=through(a.op.pc+a.op.width);
    if (!taken || !skipped || taken!==through(b.op.jumpTarget) ||
        skipped!==through(b.op.pc+b.op.width)) continue;
    const ah=cfg.blockOfPc.get(a.op.pc), bh=cfg.blockOfPc.get(b.op.pc);
    if (ah===undefined || bh===undefined || cyclic.has(ah)===cyclic.has(bh)) continue;
    const cycle=cycles.find(c=>c.includes(cyclic.has(ah)?ah:bh))!;
    if (!cycle.includes(cfg.blockOfPc.get(taken.pc)??-1) ||
        !cycle.includes(cfg.blockOfPc.get(skipped.pc)??-1)) continue;
    const home=starts[cyclic.has(ah)?0:1]!;
    const delta=home-gate.pc-1;
    if (delta < -32768 || delta > 32767) continue;
    const code=proto.code.slice();code[gate.pc]=encodeAd(Opcode.JUMP,0,delta);
    const instructions=decodeCodeStream(code,proto.constants.length);
    for (const i of instructions) i.originalPc=at.get(i.pc)?.originalPc??i.pc;
    return {...proto,code,instructions};
  }
  return proto;
}
