import { buildControlFlowGraph } from "../cfg/ControlFlowGraph.js";
import { CaptureType, encodeAd, isFastCall, Opcode } from "./Opcode.js";
import { decodeCodeStream, type DecodedInstruction } from "./DecodedInstruction.js";
import { successors } from "./InstructionEdges.js";
import { openTailsAt } from "../dataflow/OpenTails.js";
import type { Prototype } from "./Prototype.js";

const truth = new Set([Opcode.JUMPIF, Opcode.JUMPIFNOT]);
const comparison = new Set([
  Opcode.JUMPIFEQ, Opcode.JUMPIFNOTEQ, Opcode.JUMPIFLE, Opcode.JUMPIFNOTLE, Opcode.JUMPIFLT, Opcode.JUMPIFNOTLT,
]);
const effect = new Set([
  Opcode.GETTABLE, Opcode.GETTABLEKS, Opcode.GETTABLEN, Opcode.GETUPVAL, Opcode.GETGLOBAL,
  Opcode.CALL, Opcode.ADD, Opcode.SUB, Opcode.MUL, Opcode.MINUS, Opcode.LENGTH, Opcode.MOD,
  Opcode.SETTABLE, Opcode.NEWTABLE, Opcode.DUPTABLE,
]);
type Value = string | number;
type Lane = {pc: number; registers: Value[]};
const next = (instruction: DecodedInstruction) => instruction.pc + instruction.width;
const immediateTruth = (value: Value): boolean | undefined =>
  typeof value !== "string" ? undefined : value !== "nil" && value !== "false";

function literal(p: Prototype, op: DecodedInstruction): string | undefined {
  if (op.opcode === Opcode.LOADNIL) return "nil";
  if (op.opcode === Opcode.LOADN) return "int:" + op.d;
  if (op.opcode === Opcode.LOADB && op.c === 0) return op.b === 0 ? "false" : "true";
  if (op.opcode !== Opcode.LOADK && op.opcode !== Opcode.LOADKX) return undefined;
  const k = p.constants[op.constantIndex ?? -1];
  if (k?.kind === "nil") return "nil";
  if (k?.kind === "boolean") return k.value ? "true" : "false";
  // Compare actual pool slots, not formatted numbers or decoded string text.
  if (k?.kind === "number" || k?.kind === "string") return "pool:" + op.constantIndex;
}

/** Both frontiers begin in the same VM state. Prove equality by matching
 * their ordered effects and keeping separate register assignments across
 * guarded scratch copies. Never replace an arbitrary conditional by a
 * speculative branch choice. Unknown instructions exhaust the proof. */
export function shareTypedNumericFrontiers(p: Prototype): Prototype {
  const ops = p.instructions;
  // Do not reason about slots that an effect can update through an open cell.
  if (p.locals.length || p.feedback.length || ops.length > 8192 ||
      !ops.some(i => i.opcode === Opcode.FORNPREP) ||
      ops.some(i => i.capture?.type === CaptureType.REF)) return p;
  const cfg = buildControlFlowGraph(p), b = cfg.blocks;
  const at = new Map(ops.map(i => [i.pc, i]));
  const steps = b.filter(s => !s.unreachable && s.instructions.at(-1)?.opcode === Opcode.FORNLOOP);
  let tails: Map<number, number> | undefined;
  const edits = new Map<number, number>();

  function unreadUntilOverwrite(pc: number, r: number, known: ReadonlyMap<number, boolean>): boolean {
    const queue: [number, ReadonlyMap<number, boolean>][] = [[pc, known]];
    const seen = new Set<string>();
    for (let n = 0; n < queue.length; n++) {
      const [pc, facts] = queue[n]!;
      const key = pc + ":" + [...facts].sort((a, b) => a[0] - b[0]).map(([k, v]) => k + "=" + v).join(",");
      if (seen.has(key)) continue;
      if (seen.size >= 1200) return false;
      seen.add(key);
      const i = at.get(pc);
      if (!i) return false;
      const open = i.call?.argumentCount === "multret" ||
        i.opcode === Opcode.RETURN && i.b === 0 || i.opcode === Opcode.SETLIST && i.c === 0;
      const tail = open ? (tails ??= openTailsAt(ops)).get(pc) : undefined;
      // A certified open producer supplies the tail slots, not old scratch.
      const readsOld = tail === undefined || r < tail ||
        (i.opcode === Opcode.CALL || i.opcode === Opcode.CALLFB || i.opcode === Opcode.SETLIST) && r === i.a;
      if (readsOld && (i.uses.includes(r) || (open && r >= (i.opcode === Opcode.SETLIST ? i.b : i.a))) ||
          i.capture && i.capture.source === r || i.opcode === Opcode.NATIVECALL || isFastCall(i.opcode)) return false;
      if (i.defs.includes(r) && i.jumpTarget === undefined && i.call?.resultCount !== "multret" &&
          !(i.opcode === Opcode.GETVARARGS && i.b === 0)) continue;

      const factsAfter = new Map(facts);
      for (const w of i.defs) factsAfter.delete(w);
      if (i.opcode === Opcode.MOVE && facts.has(i.b)) factsAfter.set(i.a, facts.get(i.b)!);
      const k = literal(p, i);
      if (k !== undefined) factsAfter.set(i.a, immediateTruth(k)!);
      if (i.call) for (const slot of factsAfter.keys()) if (slot >= i.a) factsAfter.delete(slot);
      if (truth.has(i.opcode) && i.jumpTarget !== undefined) {
        const positive = i.opcode === Opcode.JUMPIF;
        for (const [to, value] of [[i.jumpTarget, positive], [next(i), !positive]] as const) {
          if (!facts.has(i.a) || facts.get(i.a) === value)
            queue.push([to, new Map([...factsAfter, [i.a, value]])]);
        }
      } else for (const to of successors(i, next(i))) queue.push([to, factsAfter]);
    }
    return true;
  }

  function prove(first: number, second: number): boolean {
    const initial = Array.from({length: p.maxStackSize}, (_, i) => i);
    let id = initial.length, fuel = 450;
    const value = () => id++;
    function walk(x: Lane, y: Lane, facts: ReadonlyMap<Value, boolean>, steps: number): boolean {
      for (;;) {
        if (--fuel < 0 || ++steps > 100) return false;
        if (x.pc === y.pc) {
          const common = new Map<number, boolean>();
          for (let r = 0; r < initial.length; r++) {
            if (x.registers[r] !== y.registers[r]) continue;
            const v = x.registers[r]!, known = immediateTruth(v) ?? facts.get(v);
            if (known !== undefined) common.set(r, known);
          }
          if (!x.registers.some((v, r) => v !== y.registers[r] && !unreadUntilOverwrite(x.pc, r, common))) return true;
        }
        let advanced = false;
        for (const a of [x, y]) {
          const op = at.get(a.pc);
          if (!op) return false;
          if ((op.opcode === Opcode.JUMP || op.opcode === Opcode.JUMPX) && op.jumpTarget !== undefined) {
            a.pc = op.jumpTarget; advanced = true; break;
          }
          if (op.opcode === Opcode.NOP) { a.pc = next(op); advanced = true; break; }
          const k = literal(p, op);
          if (k !== undefined || op.opcode === Opcode.MOVE) {
            a.registers[op.a] = k ?? a.registers[op.b]!;
            a.pc = next(op); advanced = true; break;
          }
          if (truth.has(op.opcode) && op.jumpTarget !== undefined) {
            const v = a.registers[op.a]!, positive = op.opcode === Opcode.JUMPIF;
            const known = immediateTruth(v) ?? facts.get(v);
            if (known !== undefined) {
              a.pc = known === positive ? op.jumpTarget : next(op); advanced = true; break;
            }
            for (const outcome of [false,true]) {
              const c = {pc: x.pc, registers: x.registers.slice()}, d = {pc: y.pc, registers: y.registers.slice()};
              (a === x ? c : d).pc = outcome === positive ? op.jumpTarget : next(op);
              if (!walk(c, d, new Map([...facts, [v, outcome]]), steps)) return false;
            }
            return true;
          }
        }
        if (advanced) continue;
        const a = at.get(x.pc)!, b = at.get(y.pc)!;
        if (a.opcode !== b.opcode) return false;
        // The same poll is still executed on either path.
        if (a.opcode === Opcode.JUMPBACK && x.pc === y.pc && a.jumpTarget !== undefined) {
          x.pc = y.pc = a.jumpTarget; continue;
        }
        if (!effect.has(a.opcode) && !comparison.has(a.opcode)) return false;
        if (a.call && (a.b === 0 || a.c === 0 || a.a !== b.a || a.b !== b.b || a.c !== b.c)) return false;
        if ((a.opcode === Opcode.NEWTABLE || a.opcode === Opcode.DUPTABLE) && x.pc !== y.pc ||
            a.opcode === Opcode.GETUPVAL && a.b !== b.b ||
            (a.opcode === Opcode.GETGLOBAL || a.opcode === Opcode.GETTABLEKS) && a.aux !== b.aux ||
            a.opcode === Opcode.GETTABLEN && a.c !== b.c) return false;
        if (a.defs.length !== b.defs.length || a.uses.length !== b.uses.length ||
            a.uses.some((r, n) => x.registers[r] !== y.registers[b.uses[n]!])) return false;
        if (a.call) {
          for (let r = a.a; r < initial.length; r++) {
            const same = x.registers[r] === y.registers[r];
            x.registers[r] = value(); y.registers[r] = same ? x.registers[r]! : value();
          }
        }
        for (let n = 0; n < a.defs.length; n++) {
          x.registers[a.defs[n]!] = y.registers[b.defs[n]!] = value();
        }
        if (comparison.has(a.opcode)) {
          if (a.jumpTarget === undefined || b.jumpTarget === undefined) return false;
          for (const taken of [false,true]) {
            const c = {pc: taken ? a.jumpTarget : next(a), registers: x.registers.slice()};
            const d = {pc: taken ? b.jumpTarget : next(b), registers: y.registers.slice()};
            if (!walk(c, d, facts, steps)) return false;
          }
          return true;
        }
        x.pc = next(a); y.pc = next(b);
      }
    }
    return walk({pc: first, registers: initial.slice()}, {pc: second, registers: initial.slice()}, new Map(), 0);
  }

  for (const block of b) {
    const prep = block.instructions.at(-1), gate = b[block.fallthrough ?? -1], first = gate?.instructions[0];
    if (block.unreachable || prep?.opcode !== Opcode.FORNPREP || !gate || !first || first.width !== 1 ||
        gate.predecessors.length !== 1 || gate.predecessors[0] !== block.id) continue;
    const choices = steps.filter(s => s.instructions.at(-1)!.a === prep.a && s.branch !== undefined && s.branch !== gate.id);
    if (choices.length !== 1) continue;
    const hot = b[choices[0]!.branch!]!.startPc, distance = hot - first.pc - 1;
    if (distance < -32768 || distance > 32767 || ops.some(i => i.pc < first.pc &&
        i.jumpTarget !== undefined && i.jumpTarget >= first.pc &&
        (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT))) continue;
    if (prove(first.pc, hot)) edits.set(first.pc, encodeAd(Opcode.JUMP, 0, distance));
  }
  if (!edits.size) return p;
  const code = p.code.slice();
  for (const [pc, word] of edits) code[pc] = word;
  const origin = new Map(ops.map(i => [i.pc, i.originalPc ?? i.pc]));
  const instructions = decodeCodeStream(code, p.constants.length).map(i => ({ ...i, originalPc: origin.get(i.pc) }));
  return { ...p, code, instructions };
}
