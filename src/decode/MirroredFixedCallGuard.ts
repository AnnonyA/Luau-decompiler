import { decodeCodeStream, type DecodedInstruction } from "./DecodedInstruction.js";
import { successors } from "./InstructionEdges.js";
import { CaptureType, encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

const truthJump = (op: Opcode) => op === Opcode.JUMPIF || op === Opcode.JUMPIFNOT;
const definiteWrite = new Set([Opcode.MOVE, Opcode.LOADN, Opcode.LOADK, Opcode.LOADKX,
  Opcode.LOADB, Opcode.LOADNIL, Opcode.NEWTABLE, Opcode.GETIMPORT, Opcode.GETGLOBAL,
  Opcode.GETTABLE, Opcode.GETTABLEKS, Opcode.GETTABLEN, Opcode.MUL, Opcode.ADDK, Opcode.LENGTH, Opcode.CONCAT]);
const transparent = new Set([Opcode.NOP, Opcode.MOVE, Opcode.LOADN, Opcode.LOADK, Opcode.LOADKX,
  Opcode.LOADB, Opcode.LOADNIL, Opcode.JUMP, Opcode.JUMPIF, Opcode.JUMPIFNOT]);

/** Join mirrored import-call guard entries only when both call the same
 * callee with the same fixed inputs, have the same conditional exits, and
 * the setup scratch cannot be observed from either exit. */
export function shareMirroredFixedCallGuard(proto: Prototype): Prototype {
  const ops = proto.instructions;
  if (proto.locals.length || proto.feedback.length || ops.length > 1500 ||
      !ops.some(i => i.opcode === Opcode.GETIMPORT) || !ops.some(i => i.opcode === Opcode.CALL && i.b === 2 && i.c === 2)) return proto;
  const byPc = new Map(ops.map((i, n) => [i.pc, n]));
  const at = (pc: number | undefined) => pc === undefined ? undefined : ops[byPc.get(pc) ?? -1];
  const next = (i: DecodedInstruction) => at(i.pc + i.width);
  const pinned = ops.flatMap(i => i.jumpTarget !== undefined &&
    (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)
    ? [[i.pc, i.jumpTarget] as const] : []);
  const covered = (pc: number) => pinned.some(([lo, hi]) => lo <= pc && pc <= hi);
  const captures = new Set(ops.filter(i => i.capture?.type === CaptureType.REF).map(i => i.capture!.source));
  const targets = new Set(ops.flatMap(i => i.jumpTarget === undefined ? [] : [i.jumpTarget]));
  const straight = (op: DecodedInstruction | undefined) => {
    let fuel = 4;
    while (op?.opcode === Opcode.JUMP && --fuel > 0) {
      if (covered(op.pc)) return;
      op = at(op.jumpTarget);
    }
    return op;
  };
  const unused = (start: number, slot: number) => {
    if (captures.has(slot)) return false;
    const pending: Array<[number, Map<number, boolean>]> = [[start, new Map()]];
    const seen = new Map<number, Map<number, boolean>[]>();
    let budget = 450;
    while (pending.length) {
      const [pc, facts] = pending.pop()!, node = at(pc);
      if (!node) return false;
      const prior = seen.get(pc) ?? [];
      const covers = (a: Map<number, boolean>, b: Map<number, boolean>) => [...a].every(([r, v]) => b.get(r) === v);
      if (prior.some(x => covers(x, facts))) continue;
      if (--budget < 0 || facts.size > 14) return false;
      seen.set(pc, [...prior.filter(x => !covers(facts, x)), new Map(facts)]);
      const { opcode, a, b, c } = node, fall = next(node)?.pc;
      if (opcode === Opcode.FASTCALL || opcode === Opcode.FASTPCALL || opcode === Opcode.NATIVECALL || node.uses.includes(slot)) return false;
      const from = node.call?.argumentCount === "multret" ? a : opcode === Opcode.SETLIST && c === 0 ? b :
        opcode === Opcode.RETURN && b === 0 ? a : undefined;
      if (from !== undefined && slot >= from) {
        const previous = ops[(byPc.get(pc) ?? 0) - 1];
        if (!previous || targets.has(pc) || covered(pc) || previous.a >= slot ||
          !(previous.call?.resultCount === "multret" || previous.opcode === Opcode.GETVARARGS && previous.b === 0)) return false;
      }
      if (a === slot && definiteWrite.has(opcode)) continue;
      const known = facts.get(a), moved = facts.get(b), out = new Map(facts);
      for (const d of node.defs) out.delete(d);
      if (opcode === Opcode.MOVE && moved !== undefined) out.set(a, moved);
      else if (opcode === Opcode.LOADN) out.set(a, true);
      else if (opcode === Opcode.LOADB) out.set(a, b !== 0);
      else if (opcode === Opcode.LOADNIL) out.set(a, false);
      else if (!transparent.has(opcode)) out.clear();
      if (truthJump(opcode)) {
        for (const value of known === undefined ? [false,true] : [known]) {
          const to = value === (opcode === Opcode.JUMPIF) ? node.jumpTarget : fall;
          if (to === undefined) return false;
          pending.push([to, new Map(out).set(a,value)]);
        }
      } else {
        const dest = new Set(successors(node, fall));
        if (isFastCall(opcode) && node.jumpTarget !== undefined) dest.add(node.jumpTarget);
        for (const target of dest) pending.push([target, out]);
      }
    }
    return true;
  };
  type Path = { values: number[]; facts: Map<number, boolean>; visited: Set<number> };
  type Trace = { path: Path; call: DecodedInstruction; yes: number; no: number };
  const trace = (first: DecodedInstruction): Trace[] | undefined => {
    const start = next(first);
    if (!start) return;
    const initial = Array.from({length: proto.maxStackSize}, (_, i) => i);
    initial[first.a] = -1;
    const pending: Array<[DecodedInstruction, Path]> = [[start, { values: initial, facts: new Map(), visited: new Set() }]];
    const output: Trace[] = [];
    let budget = 60;
    while (pending.length) {
      const [op, path] = pending.pop()!;
      if (--budget < 0 || output.length > 8 || path.visited.has(op.pc) || covered(op.pc)) return;
      path.visited.add(op.pc);
      if (op.opcode === Opcode.CALL) {
        if (op.a !== first.a || op.b !== 2 || op.c !== 2 || path.values[op.a] !== -1) return;
        const guard = next(op);
        if (guard?.opcode !== Opcode.JUMPIFNOT || guard.a !== op.a || covered(guard.pc)) return;
        const yes = straight(next(guard))?.pc, no = straight(at(guard.jumpTarget))?.pc;
        if (yes === undefined || no === undefined || yes === no) return;
        output.push({ path, call: op, yes, no });
        continue;
      }
      if (truthJump(op.opcode)) {
        const expression = path.values[op.a];
        if (expression === undefined) return;
        const decision = path.facts.get(expression);
        for (const value of decision === undefined ? [false,true] : [decision]) {
          const to = value === (op.opcode === Opcode.JUMPIF) ? at(op.jumpTarget) : next(op);
          if (!to) return;
          pending.push([to, { values: path.values.slice(), facts: new Map(path.facts).set(expression,value), visited: new Set(path.visited) }]);
        }
        continue;
      }
      if (op.opcode === Opcode.MOVE) {
        if (captures.has(op.a)) return;
        path.values[op.a] = path.values[op.b]!;
      } else if (op.opcode !== Opcode.JUMP && op.opcode !== Opcode.NOP) return;
      const to = op.opcode === Opcode.JUMP ? at(op.jumpTarget) : next(op);
      if (!to) return;
      pending.push([to, path]);
    }
    return output;
  };
  for (const select of ops) {
    if (!truthJump(select.opcode) || select.jumpTarget === undefined || select.jumpTarget <= select.pc || covered(select.pc)) continue;
    const left = next(select), right = at(select.jumpTarget);
    if (left?.opcode !== Opcode.GETIMPORT || right?.opcode !== Opcode.GETIMPORT || left.rawWord !== right.rawWord ||
      left.aux !== right.aux || covered(left.pc) || covered(right.pc)) continue;
    const a = trace(left), b = trace(right);
    if (!a?.length || !b?.length) continue;
    let paired = false;
    const cache = new Map<string, boolean>();
    const safe = (pc: number, slot: number) => {
      const key = `${pc}:${slot}`;
      if (!cache.has(key)) cache.set(key, unused(pc,slot));
      return cache.get(key)!;
    };
    const matches = a.every(x => b.every(y => {
      if ([...x.path.facts].some(([r,v]) => y.path.facts.has(r) && y.path.facts.get(r) !== v)) return true;
      paired = true;
      if (x.call.rawWord !== y.call.rawWord || x.yes !== y.yes || x.no !== y.no ||
          x.path.values[x.call.a + 1] !== y.path.values[y.call.a + 1]) return false;
      return x.path.values.every((v,r) => v === y.path.values[r] || safe(x.yes,r) && safe(x.no,r));
    }));
    if (!paired || !matches) continue;
    const code = proto.code.slice();
    code[select.pc] = encodeAd(Opcode.JUMP, 0, select.jumpTarget - select.pc - 1);
    const instructions = decodeCodeStream(code, proto.constants.length);
    for (const [n, op] of instructions.entries()) op.originalPc = ops[n]!.originalPc ?? op.pc;
    return { ...proto, code, instructions };
  }
  return proto;
}
