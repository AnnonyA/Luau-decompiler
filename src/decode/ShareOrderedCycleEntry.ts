import {buildControlFlowGraph} from "../cfg/ControlFlowGraph.js";
import {findCyclicComponents} from "../cfg/Cycles.js";
import {decodeCodeStream, type DecodedInstruction} from "./DecodedInstruction.js";
import {encodeAd, isFastCall, Opcode} from "./Opcode.js";
import type {Prototype} from "./Prototype.js";

const ordered = (o: Opcode) => o === Opcode.JUMPIFLT || o === Opcode.JUMPIFNOTLT ||
  o === Opcode.JUMPIFLE || o === Opcode.JUMPIFNOTLE;

/** Two entries into a cycle can compute the same ordered pretest, with
 * one reached by the native backedge. Bypass only the first-trip copy.
 * The ordered comparison, its successors and the backedge poll remain. */
export function shareOrderedCycleEntry(proto: Prototype): Prototype {
  const ops = proto.instructions;
  if (proto.locals.length || proto.feedback.length || ops.length > 4096 ||
    !ops.some(i => i.opcode === Opcode.JUMPBACK) || !ops.some(i => ordered(i.opcode)) ||
    ops.some(i => i.capture || i.opcode === Opcode.CLOSEUPVALS ||
      i.opcode === Opcode.FASTCALL || i.opcode === Opcode.FASTPCALL ||
      i.opcode === Opcode.FINCONSTRUCT || i.opcode === Opcode.NATIVECALL)) return proto;

  const cfg = buildControlFlowGraph(proto);
  const at = new Map(ops.map((i, n) => [i.pc, n]));
  const get = (pc: number | undefined) => pc === undefined ? undefined : ops[at.get(pc) ?? -1];
  const next = (i: DecodedInstruction) => ops[at.get(i.pc)! + 1]?.pc;
  const pinned = new Set<number>();
  for (const i of ops) if (i.jumpTarget !== undefined &&
    (isFastCall(i.opcode) || i.opcode === Opcode.LOADB)) {
    for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
  }
  const destination = (pc: number | undefined) => {
    for (let n = 0; pc !== undefined && n < 8; n++) {
      const i = get(pc);
      if (!i) return undefined;
      if (pinned.has(pc)) return pc;
      if (i.opcode === Opcode.JUMP || i.opcode === Opcode.JUMPX) pc = i.jumpTarget;
      else if (i.opcode === Opcode.NOP) pc = next(i);
      else return pc;
    }
    return undefined;
  };

  for (const component of findCyclicComponents(cfg)) {
    if (component.length > 16) continue;
    const members = new Set(component);
    const incoming = component.flatMap(id => cfg.blocks[id]!.predecessors
      .filter(p => !members.has(p) && !cfg.blocks[p]!.unreachable).map(parent => ({id, parent})));
    if (incoming.length !== 2) continue;
    const viaGuard = incoming.find(({id,parent}) => cfg.blocks[parent]!.branch === id &&
      cfg.blocks[id]!.predecessors.some(p => members.has(p) &&
        cfg.blocks[p]!.instructions.at(-1)?.opcode === Opcode.JUMPBACK));
    if (!viaGuard) continue;
    const side = incoming.find(edge => edge !== viaGuard)!;
    const pred = cfg.blocks[viaGuard.parent]!;
    const guard = pred.instructions.at(-1);
    if (!guard || pinned.has(guard.pc) ||
      (guard.opcode !== Opcode.JUMPIF && guard.opcode !== Opcode.JUMPIFNOT)) continue;
    const cold = cfg.blocks[pred.fallthrough ?? -1], hot = cfg.blocks[pred.branch ?? -1];
    if (!cold || !hot || cold === hot || !members.has(hot.id) ||
      (members.has(cold.id) ? side.id !== cold.id || side.parent !== pred.id : side.parent !== cold.id) ||
      cold.predecessors.filter(id => !cfg.blocks[id]!.unreachable).some(id => id !== pred.id)) continue;

    const [load, cmp] = cold.instructions;
    if (cold.instructions.length !== 2 || load?.opcode !== Opcode.LOADN || !cmp ||
      !ordered(cmp.opcode) || !cmp.uses.includes(load.a) ||
      [load.pc, cmp.pc, cmp.pc + 1].some(pc => pinned.has(pc))) continue;
    const skip = destination(next(cmp)), take = destination(cmp.jumpTarget);
    if (skip === undefined || take === undefined || take === skip) continue;

    const register = (r: number) => "r" + r;
    const expected = (r: number) => r === load.a ? "n" + load.d : register(r);
    type Lane = {pc: number | undefined; values: Map<number,string>; facts: Map<string,boolean>};
    const work: Lane[] = [{pc:hot.startPc, values:new Map(), facts:new Map()}];
    const visited = new Set<number>(), scratch = new Set<number>(), liveIn = new Set<number>();
    let budget = 32, proved = true;
    for (const lane of work) {
      const {values, facts} = lane;
      const value = (r: number) => values.get(r) ?? register(r);
      const local = new Set<number>();
      let pc = lane.pc;
      for (;;) {
        const i = get(pc);
        if (!i || --budget < 0 || local.has(i.pc) || pinned.has(i.pc) ||
          (i.width === 2 && pinned.has(i.pc + 1)) || !members.has(cfg.blockOfPc.get(i.pc) ?? -1)) {
          proved = false; break;
        }
        visited.add(i.pc); local.add(i.pc);
        for (const r of i.uses) if (!values.has(r)) liveIn.add(r);
        if (ordered(i.opcode)) {
          if (i.opcode !== cmp.opcode || i.a !== cmp.a || i.aux !== cmp.aux ||
            i.uses.some(r => value(r) !== expected(r)) || value(load.a) !== expected(load.a) ||
            destination(next(i)) !== skip || destination(i.jumpTarget) !== take) proved = false;
          for (const [r, v] of values) if (v !== expected(r)) scratch.add(r);
          break;
        }
        if (i.opcode === Opcode.MOVE) values.set(i.a, value(i.b));
        else if (i.opcode === Opcode.LOADN) values.set(i.a, "n" + i.d);
        else if (i.opcode === Opcode.JUMP) {pc = i.jumpTarget; continue;}
        else if (i.opcode === Opcode.JUMPIF || i.opcode === Opcode.JUMPIFNOT) {
          const key = value(i.a), truth = key.startsWith("n") ? true : facts.get(key);
          const positive = i.opcode === Opcode.JUMPIF;
          if (truth === undefined) {
            const alternative = new Map(facts);
            alternative.set(key, positive);
            work.push({pc:i.jumpTarget, values:new Map(values), facts:alternative});
            facts.set(key, !positive);
          } else if (truth === positive) {pc = i.jumpTarget; continue;}
        } else if (i.opcode !== Opcode.NOP) {proved = false; break;}
        pc = next(i);
      }
      if (!proved) break;
    }
    if (!proved || [...scratch].some(r => liveIn.has(r))) continue;
    const prefixBlocks = new Set([...visited].map(pc => cfg.blockOfPc.get(pc)!));
    if ([...prefixBlocks].some(id => id !== hot.id && cfg.blocks[id]!.predecessors.some(
      p => !cfg.blocks[p]!.unreachable && !prefixBlocks.has(p)))) continue;
    // Extra writes must not be observable outside the copied prefix,
    // including through dynamically sized arguments, returns or lists.
    if (scratch.size && ops.some(i => !visited.has(i.pc) &&
      [...scratch].some(r => i.uses.includes(r) ||
        (i.call?.argumentCount === "multret" || i.opcode === Opcode.RETURN && i.b === 0) && r >= i.a ||
        i.opcode === Opcode.SETLIST && i.c === 0 && r >= i.b))) continue;

    const distance = hot.startPc - load.pc - 1;
    if (distance < -32768 || distance > 32767) continue;
    const code = proto.code.slice();
    code[load.pc] = encodeAd(Opcode.JUMP, 0, distance);
    const instructions = decodeCodeStream(code, proto.constants.length);
    for (const i of instructions) i.originalPc = get(i.pc)?.originalPc ?? i.pc;
    return {...proto, code, instructions};
  }
  return proto;
}
