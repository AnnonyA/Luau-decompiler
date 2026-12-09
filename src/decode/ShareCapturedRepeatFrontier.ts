import { buildControlFlowGraph } from "../cfg/ControlFlowGraph.js";
import { decodeCodeStream, type DecodedInstruction } from "./DecodedInstruction.js";
import { successors } from "./InstructionEdges.js";
import { encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

type Value = string | number;
type Lane = { pc: number; regs: Value[] };
const next = (i: DecodedInstruction) => i.pc + i.width;
const truth = (i: DecodedInstruction) => i.opcode === Opcode.JUMPIF || i.opcode === Opcode.JUMPIFNOT;
const truthOf = (v: Value) => typeof v === "number" ? undefined : v !== "nil" && v !== "false";

function literal(p: Prototype, i: DecodedInstruction): string | undefined {
  if (i.opcode === Opcode.LOADNIL) return "nil";
  if (i.opcode === Opcode.LOADN) return `number:${i.d}`;
  if (i.opcode === Opcode.LOADB && i.c === 0) return i.b ? "true" : "false";
  if (i.opcode !== Opcode.LOADK && i.opcode !== Opcode.LOADKX) return;
  const k = p.constants[i.constantIndex ?? -1];
  if (k?.kind === "number") return `pool:${i.constantIndex}`;
  if (k?.kind === "boolean") return k.value ? "true" : "false";
  if (k?.kind === "nil") return "nil";
}

/** Recover a single-entry repeat when the first visit chooses between two
 * equivalent upvalue-update frontiers. Match reads and arithmetic in order
 * (arithmetic can invoke metamethods) and keep the shared write/test intact. */
export function shareCapturedRepeatFrontier(p: Prototype): Prototype {
  const ops = p.instructions;
  if (p.locals.length || p.feedback.length || ops.length > 384 || !p.numUpvalues ||
      !ops.some(i => i.opcode === Opcode.SETUPVAL) || ops.some(i => isFastCall(i.opcode) ||
        i.opcode === Opcode.CAPTURE || i.opcode === Opcode.CLOSEUPVALS || i.opcode === Opcode.NATIVECALL ||
        i.opcode === Opcode.BREAK || i.opcode === Opcode.FINCONSTRUCT || i.call?.argumentCount === "multret" ||
        i.call?.resultCount === "multret" || i.opcode === Opcode.GETVARARGS && i.b === 0 ||
        i.opcode === Opcode.RETURN && i.b === 0 || i.opcode === Opcode.SETLIST && i.c === 0)) return p;
  const cfg = buildControlFlowGraph(p);
  const at = new Map(ops.map(i => [i.pc, i]));
  const width = p.maxStackSize;

  function unread(pc: number, reg: number, known: Map<number, boolean>): boolean {
    const queue: [number, Map<number, boolean>][] = [[pc, known]];
    const seen = new Set<string>();
    for (let pos = 0; pos < queue.length; pos++) {
      const [pc, facts] = queue[pos]!;
      const key = pc + ":" + [...facts].sort((a,b) => a[0]-b[0]).map(([r,v]) => r + "=" + v).join(",");
      if (seen.has(key)) continue;
      if (seen.size === 256) return false;
      seen.add(key);
      const i = at.get(pc);
      if (!i || i.uses.includes(reg)) return false;
      if (i.defs.includes(reg)) continue;
      const after = new Map(facts);
      for (const r of i.defs) after.delete(r);
      if (i.call) for (const r of after.keys()) if (r >= i.a) after.delete(r);
      const lit = literal(p, i);
      if (lit !== undefined) after.set(i.a, truthOf(lit)!);
      if (i.opcode === Opcode.MOVE && facts.has(i.b)) after.set(i.a, facts.get(i.b)!);
      if (truth(i) && i.jumpTarget !== undefined) {
        const taken = i.opcode === Opcode.JUMPIF, fact = facts.get(i.a);
        if (fact !== undefined) queue.push([fact === taken ? i.jumpTarget : next(i), after]);
        else for (const v of [false,true])
          queue.push([v === taken ? i.jumpTarget : next(i), new Map([...after, [i.a, v]])]);
      } else for (const dest of successors(i, next(i))) queue.push([dest, after]);
    }
    return true;
  }

  for (const loop of cfg.blocks) {
    const [write, read, candidate, comparison] = loop.instructions;
    if (loop.unreachable || write?.opcode !== Opcode.SETUPVAL ||
        read?.opcode !== Opcode.GETUPVAL || read.b !== write.b) continue;
    // The shared test can compare the reread cell directly to a literal,
    // or materialize that literal in a distinct scratch register first.
    // Accept only the native not-equal direction with fallthrough retry;
    // do not change either successor or skip any part of the comparison.
    const fused = loop.instructions.length === 3 && candidate?.opcode === Opcode.JUMPXEQKN;
    const materialized = loop.instructions.length === 4 && candidate?.opcode === Opcode.LOADK &&
        p.constants[candidate.constantIndex ?? -1]?.kind === "number" &&
        candidate.a !== read.a && comparison?.opcode === Opcode.JUMPIFNOTEQ && comparison.aux === candidate.a;
    const test = fused ? candidate : materialized ? comparison : undefined;
    if (!test || test.a !== read.a || test.jumpTarget === undefined || loop.fallthrough === undefined) continue;
    const fromRetry = new Set<number>();
    const pending = [loop.fallthrough];
    while (pending.length) {
      const id = pending.pop()!;
      if (id === loop.id || id === loop.branch || fromRetry.has(id)) continue;
      fromRetry.add(id);
      if (fromRetry.size > 24) break;
      pending.push(...cfg.blocks[id]!.successors);
    }
    if (fromRetry.size > 24 || ![...fromRetry].some(id => cfg.blocks[id]!.successors.includes(loop.id))) continue;

    for (const from of cfg.blocks) {
      const select = from.instructions.at(-1);
      const cold = select && at.get(next(select));
      const hot = select?.jumpTarget === undefined ? undefined : at.get(select.jumpTarget);
      if (from.unreachable || !select || !truth(select) || !cold || !hot ||
          cold.opcode !== Opcode.GETUPVAL || hot.rawWord !== cold.rawWord || cold.b !== write.b ||
          cfg.blocks[from.fallthrough ?? -1]?.predecessors.length !== 1 ||
          fromRetry.has(from.id) || ops.some(i => i.opcode === Opcode.LOADB && i.jumpTarget !== undefined &&
            i.pc <= select.pc && select.pc <= i.jumpTarget)) continue;
      const seenCold = new Set<number>(), seenHot = new Set<number>();
      let fuel = 180, id = width;
      function walk(x: Lane, y: Lane, facts: ReadonlyMap<Value, boolean>): boolean {
        for (;;) {
          if (--fuel < 0) return false;
          if (x.pc === write!.pc && y.pc === write!.pc) {
            const common = new Map<number, boolean>();
            for (let r=0;r<width;r++) if (x.regs[r] === y.regs[r]) {
              const v = x.regs[r]!, found = truthOf(v) ?? facts.get(v);
              if (found !== undefined) common.set(r, found);
            }
            return x.regs.every((v,r) => v === y.regs[r] || unread(write!.pc,r,common));
          }
          let advanced = false;
          for (const lane of [x,y]) {
            if (lane.pc === write!.pc) continue;
            const i = at.get(lane.pc);
            if (!i) return false;
            const bid = cfg.blockOfPc.get(i.pc);
            if (bid !== undefined) (lane === x ? seenCold : seenHot).add(bid);
            if (i.opcode === Opcode.NOP || i.opcode === Opcode.JUMP || i.opcode === Opcode.JUMPX) {
              lane.pc = i.jumpTarget ?? next(i); advanced = true; break;
            }
            const k = literal(p, i);
            if (k !== undefined || i.opcode === Opcode.MOVE) {
              lane.regs[i.a] = k ?? lane.regs[i.b]!;
              lane.pc = next(i); advanced = true; break;
            }
            if (truth(i) && i.jumpTarget !== undefined) {
              const taken = i.opcode === Opcode.JUMPIF, v = lane.regs[i.a]!;
              const fact = truthOf(v) ?? facts.get(v);
              if (fact !== undefined) {
                lane.pc = fact === taken ? i.jumpTarget : next(i); advanced = true; break;
              }
              for (const outcome of [false,true]) {
                const a = {pc:x.pc,regs:x.regs.slice()}, b = {pc:y.pc,regs:y.regs.slice()};
                (lane === x ? a : b).pc = outcome === taken ? i.jumpTarget : next(i);
                if (!walk(a,b,new Map([...facts,[v,outcome]]))) return false;
              }
              return true;
            }
          }
          if (advanced) continue;
          const a = at.get(x.pc), b = at.get(y.pc);
          if (!a || !b || a.opcode !== b.opcode) return false;
          if (a.opcode === Opcode.GETUPVAL) {
            if (a.b !== b.b) return false;
          } else if (a.opcode === Opcode.MUL || a.opcode === Opcode.MOD) {
            if (x.regs[a.b] !== y.regs[b.b] || x.regs[a.c] !== y.regs[b.c]) return false;
          } else if (a.opcode === Opcode.MULK || a.opcode === Opcode.MODK) {
            if (x.regs[a.b] !== y.regs[b.b] || a.c !== b.c) return false;
          } else return false;
          x.regs[a.a] = y.regs[b.a] = id++;
          x.pc = next(a); y.pc = next(b);
        }
      }
      const regs = Array.from({length:width},(_,i) => i);
      if (!walk({pc:cold.pc,regs:regs.slice()},{pc:hot.pc,regs:regs.slice()},new Map()) ||
          [...seenCold].some(b => fromRetry.has(b)) ||
          ![...seenHot].some(b => fromRetry.has(b))) continue;
      const offset = hot.pc - select.pc - 1;
      if (offset < -32768 || offset > 32767) continue;
      const code = p.code.slice();
      code[select.pc] = encodeAd(Opcode.JUMP,0,offset);
      const origins = new Map(ops.map(i => [i.pc,i.originalPc ?? i.pc]));
      const instructions = decodeCodeStream(code,p.constants.length).map(i => ({...i,originalPc:origins.get(i.pc)}));
      return {...p,code,instructions};
    }
  }
  return p;
}
