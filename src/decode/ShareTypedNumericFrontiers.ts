import { buildControlFlowGraph } from "../cfg/ControlFlowGraph.js";
import { computeDominators } from "../cfg/Dominators.js";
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
  return shareFrontiers(p);
}

export function shareEquivalentNumericExit(p: Prototype, onShared: (prepPc: number) => void): Prototype {
  return shareFrontiers(p, onShared);
}

function shareFrontiers(p: Prototype, onSharedExit?: (prepPc: number) => void): Prototype {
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

  function unreadUntilOverwrite(pc: number, r: number, known: ReadonlyMap<number, boolean>, joinFacts: boolean): boolean {
    const queue: [number, ReadonlyMap<number, boolean>][] = [[pc, known]];
    // At a join, only facts common to all paths are guaranteed. If a
    // later path weakens the state, revisit all newly feasible successors.
    // Keeping a separate key per fact combination can exhaust the proof
    // on a series of independent branches without observing the slot.
    const seen = new Map<number, ReadonlyMap<number, boolean>>();
    const exactStates = new Set<string>();
    let visited = 0;
    for (let n = 0; n < queue.length; n++) {
      const [pc, arriving] = queue[n]!;
      let facts = arriving;
      if (joinFacts) {
        const previous = seen.get(pc);
        if (previous) {
          facts = new Map([...previous].filter(([slot, value]) => arriving.get(slot) === value));
          if (facts.size === previous.size) continue;
        }
        seen.set(pc, facts);
      } else {
        const key = pc + ":" + [...facts].sort((a, b) => a[0] - b[0]).map(([k, v]) => k + "=" + v).join(",");
        if (exactStates.has(key)) continue;
        exactStates.add(key);
      }
      if (++visited > 1200) return false;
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
      if (i.call || (i.opcode === Opcode.GETVARARGS && i.b === 0)) {
        for (const slot of factsAfter.keys()) if (slot >= i.a) factsAfter.delete(slot);
      }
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

  function prove(first: number, second: number, joinFacts: boolean): boolean {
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
          if (!x.registers.some((v, r) => v !== y.registers[r] && !unreadUntilOverwrite(x.pc, r, common, joinFacts))) return true;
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
        // In the direct selector, both alternatives allocate exactly once
        // into the same slot. Match the allocation's full shape and give its
        // fresh result a paired identity; the ordered proof still checks
        // every subsequent read, write and effect on that identity.
        const matchedAllocation = joinFacts && a.opcode === Opcode.NEWTABLE &&
          a.rawWord === b.rawWord && a.aux === b.aux;
        if ((a.opcode === Opcode.NEWTABLE || a.opcode === Opcode.DUPTABLE) && x.pc !== y.pc && !matchedAllocation ||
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

  let dom = onSharedExit ? computeDominators(cfg) : undefined;
  const protectedWord = (pc: number) => ops.some(i => i.jumpTarget !== undefined &&
    i.pc <= pc && pc <= i.jumpTarget && (isFastCall(i.opcode) || i.opcode === Opcode.LOADB ||
      i.opcode === Opcode.FINCONSTRUCT));
  const followExit = (id: number | undefined) => {
    for (let n = 0; id !== undefined && n < 8; n++) {
      const block = b[id], first = block?.instructions[0];
      if (!block || !first || block.unreachable || protectedWord(first.pc)) return undefined;
      if (block.instructions.length === 1 && (first.opcode === Opcode.JUMP || first.opcode === Opcode.JUMPX))
        id = block.successors[0];
      else return first;
    }
  };

  for (const block of b) {
    const prep = block.instructions.at(-1), gate = b[block.fallthrough ?? -1], first = gate?.instructions[0];
    if (block.unreachable || prep?.opcode !== Opcode.FORNPREP || !gate || !first || first.width !== 1 ||
        gate.predecessors.length !== 1 || gate.predecessors[0] !== block.id) continue;
    const choices = steps.filter(s => s.instructions.at(-1)!.a === prep.a && s.branch !== undefined && s.branch !== gate.id);
    // Distinct loops can reuse the control window. When there is more
    // than one potential latch, keep only a unique one named by the
    // prep's actual, single-instruction truth selector.
    const direct = !onSharedExit && choices.length > 1 && gate.instructions.length === 1 && truth.has(first.opcode)
      ? choices.filter(s => first.jumpTarget === b[s.branch!]!.startPc)
      : choices;
    let selected=direct;
    if (direct.length===0 && !onSharedExit && choices.length>1 && gate.instructions.length===1 && truth.has(first.opcode)) {
      // The selector may target a copy of the warm packet, not the
      // actual step's branch. Bind only a unique latch owned by this
      // prep. The ordered equivalence proof below still has to connect
      // both possible first trips to the warm packet.
      dom??=computeDominators(cfg);
      selected=choices.filter(s=>dom!.dominates(block.id,s.id)&&!dom!.dominates(s.branch!,s.id));
    }
    if (selected.length !== 1) continue;
    const latch = selected[0]!;
    if (onSharedExit) {
      // The skipped and exhausted paths can construct private tables at
      // distinct sites. They start from the same state for this comparison:
      // we only replace the exhaustion entry, not the state of that edge.
      if (!dom!.dominates(block.id, latch.id) || dom!.dominates(latch.branch!, latch.id)) continue;
      const skipped = followExit(block.branch), exhausted = followExit(latch.fallthrough);
      if (!skipped || !exhausted || skipped === exhausted || skipped.opcode !== Opcode.NEWTABLE ||
          exhausted.opcode !== Opcode.NEWTABLE || exhausted.rawWord !== skipped.rawWord ||
          exhausted.aux !== skipped.aux || exhausted.width !== 2 || protectedWord(exhausted.pc + 1)) continue;
      const distance = skipped.pc - exhausted.pc - 1;
      if (distance < -32768 || distance > 32767 || !prove(next(exhausted), next(skipped), false)) continue;
      edits.set(exhausted.pc, encodeAd(Opcode.JUMP, 0, distance));
      edits.set(exhausted.pc + 1, Opcode.NOP);
      onSharedExit(prep.pc);
      break;
    }
    const hot = b[latch.branch!]!.startPc, distance = hot - first.pc - 1;
    // An adapter already targeting this entry has nothing left to share.
    // Returning a fresh prototype for an identical jump would force a new
    // layout pass and erase the distinction between gate and stepped header.
    if ((first.opcode === Opcode.JUMP || first.opcode === Opcode.JUMPX) &&
        first.jumpTarget === hot) continue;
    if (distance < -32768 || distance > 32767 || ops.some(i => i.pc < first.pc &&
        i.jumpTarget !== undefined && i.jumpTarget >= first.pc &&
        (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT))) continue;
    // Use the joined analysis for an existing first-trip selector that
    // already has the recurring entry as a successor. Do not use it to
    // discover additional cross-region entry rewrites: these can enlarge
    // the structured region even when the register transfer is equivalent.
    const selector = gate.instructions[0];
    const joinFacts = gate.instructions.length === 1 && selector !== undefined && truth.has(selector.opcode) &&
      selector.jumpTarget === hot;
    if (prove(first.pc, hot, joinFacts)) edits.set(first.pc, encodeAd(Opcode.JUMP, 0, distance));
  }
  if (!edits.size) return p;
  const code = p.code.slice();
  for (const [pc, word] of edits) code[pc] = word;
  const origin = new Map(ops.map(i => [i.pc, i.originalPc ?? i.pc]));
  const instructions = decodeCodeStream(code, p.constants.length).map(i => ({ ...i, originalPc: origin.get(i.pc) }));
  return { ...p, code, instructions };
}
