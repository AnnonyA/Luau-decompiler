import { buildControlFlowGraph } from "../cfg/ControlFlowGraph.js";
import { computePostDominators } from "../cfg/Dominators.js";
import { decodeCodeStream, type DecodedInstruction } from "./DecodedInstruction.js";
import { successors } from "./InstructionEdges.js";
import { CaptureType, encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

const truthJump = (op: Opcode) => op === Opcode.JUMPIF || op === Opcode.JUMPIFNOT;
const scalarWrites = new Set([Opcode.MOVE, Opcode.LOADN, Opcode.LOADK, Opcode.LOADKX,
  Opcode.LOADB, Opcode.LOADNIL, Opcode.NEWTABLE, Opcode.GETIMPORT, Opcode.MUL, Opcode.ADDK, Opcode.LENGTH]);
const preservesTruth = new Set([Opcode.NOP, Opcode.COVERAGE, Opcode.MOVE, Opcode.LOADN, Opcode.LOADB,
  Opcode.LOADK, Opcode.LOADKX, Opcode.LOADNIL, Opcode.JUMP, Opcode.JUMPIF, Opcode.JUMPIFNOT]);

type Path = { end?: number; values: number[]; truth: Map<number, boolean>; effects: string[]; history: number; nextMethodCall?: number; visited: Set<number> };
type Work = { pc: number; path: Path };

/** A peeled entry can perform the same captured iteration via a different
 * set of scalar guards. Join only the plain selector, after matching every
 * possible path's ordered effects and all observable register values. The
 * native poll and the capture CLOSE are never moved. */
export function shareEquivalentCapturedRepeatEntry(proto: Prototype): Prototype {
  return shareSelector(proto, "captured");
}

export function shareEquivalentScalarLoopEntries(proto: Prototype): Prototype {
  for (let step = 0; step < 4; step++) {
    const shared = shareSelector(proto, "scalar");
    if (shared === proto) break;
    proto = shared;
  }
  return proto;
}

export function shareEquivalentGuardedConstructorEntry(proto: Prototype): Prototype {
  return shareSelector(proto, "constructor");
}

export function shareEquivalentNumericRepeatGates(proto: Prototype): Prototype {
  return shareSelector(proto,"numeric-repeat");
}

export function shareEquivalentLengthEntry(proto: Prototype): Prototype {
  return shareSelector(proto,"length-entry");
}

function shareSelector(proto: Prototype, mode: "captured" | "scalar" | "constructor" | "numeric-repeat" | "length-entry"): Prototype {
  const numericRepeat = mode === "numeric-repeat", lengthEntry = mode === "length-entry";
  const scalar = mode === "scalar" || numericRepeat || lengthEntry, constructor = mode === "constructor";
  const ops = proto.instructions;
  if (proto.locals.length || proto.feedback.length || ops.length > 1200 || proto.maxStackSize > 80 ||
      (mode === "captured" && !ops.some(i => i.opcode === Opcode.NAMECALL)) ||
      (constructor && !ops.some(i => i.opcode === Opcode.SETLIST && i.c > 0))) return proto;
  const byPc = new Map(ops.map((i, n) => [i.pc, { i, next: ops[n + 1]?.pc }]));
  const captured = [...new Set(ops.filter(i => i.capture?.type === CaptureType.REF).map(i => i.capture!.source))].sort((a, b) => a - b);
  if ((!scalar && !captured.length) || captured.length > 8) return proto;
  const polls = new Set(ops.filter((i, n) => i.opcode === Opcode.JUMPBACK && i.jumpTarget !== undefined &&
    (lengthEntry || i.jumpTarget < i.pc) && (scalar || ops[n - 1]?.opcode === Opcode.CLOSEUPVALS)).map(i => i.jumpTarget!));
  const numericPreps = new Map<number, DecodedInstruction>();
  if (scalar) for (let n = 0; n + 1 < ops.length; n++) {
    const prep = ops[n]!, select = ops[n + 1]!;
    if (prep.opcode !== Opcode.FORNPREP || !truthJump(select.opcode) ||
        select.jumpTarget === undefined || prep.jumpTarget === undefined) continue;
    const paired = ops.slice(n + 1, n + 180).filter((i) => i.opcode === Opcode.FORNLOOP &&
      i.a === prep.a && i.jumpTarget === select.jumpTarget && i.pc + i.width === prep.jumpTarget);
    if (paired.length === 1) numericPreps.set(select.pc, prep);
  }
  if (!constructor && !polls.size && !numericPreps.size) return proto;
  const pinned = ops.flatMap(i => i.jumpTarget !== undefined &&
    (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)
    ? [[i.pc, i.jumpTarget] as const] : []);
  const protectedPc = (pc: number) => pinned.some(([from, to]) => from <= pc && pc <= to);
  const cfg = buildControlFlowGraph(proto);
  const candidates = cfg.blocks.filter(block => {
    const select = block.instructions.at(-1);
    if (block.unreachable || !select || !truthJump(select.opcode) || select.jumpTarget === undefined ||
        select.jumpTarget <= select.pc || block.fallthrough === undefined || block.fallthrough === block.branch ||
        protectedPc(select.pc)) return false;
    if (constructor) {
      const ix = byPc.get(select.pc)?.i;
      if (!ix) return false;
      const pos = ops.indexOf(ix), before = ops[pos - 1];
      return block.instructions.length >= 2 && (before?.opcode === Opcode.LOADK || before?.opcode === Opcode.LOADN) &&
        select.jumpTarget - select.pc <= 50 &&
        ops.slice(pos+1,pos+45).some(op => op.opcode === Opcode.SETLIST && op.c > 0);
    }
    if (numericRepeat || lengthEntry) return polls.has(select.jumpTarget);
    const prep = numericPreps.get(select.pc);
    if (prep) return block.predecessors.length === 1 && block.instructions.length === 1 &&
      cfg.blocks[block.predecessors[0]!]!.instructions.at(-1) === prep;
    return polls.has(select.jumpTarget);
  });
  if (!candidates.length || candidates.length > 8) return proto;
  const { ipdom } = computePostDominators(cfg);
  // Only a unique, immediate producer proves a top bound here. In
  // particular a FASTCALL success edge must never bypass the producer.
  const tailBases = new Map<number, number>();
  const jumpTargets = new Set(ops.flatMap(i => i.jumpTarget === undefined ? [] : [i.jumpTarget]));
  for (let n = 1; n < ops.length; n++) {
    const current = ops[n]!, previous = ops[n - 1]!;
    if (!jumpTargets.has(current.pc) && !protectedPc(current.pc) &&
        (previous.call?.resultCount === "multret" || previous.opcode === Opcode.GETVARARGS && previous.b === 0)) {
      tailBases.set(current.pc, previous.a);
    }
  }
  const scratchUnused = (start: number, slot: number): boolean => {
    if (captured.includes(slot)) return false;
    const pending: Array<[number, Map<number, boolean>]> = [[start, new Map()]], seen = new Set<string>();
    while (pending.length) {
      const [pc, facts] = pending.pop()!;
      if (pc === proto.code.length) continue;
      const key = `${pc}:${JSON.stringify([...facts].sort((a, b) => a[0] - b[0]))}`;
      if (seen.has(key)) continue;
      if (seen.size >= (scalar || constructor ? 480 : 192) || facts.size > 16) return false;
      const point = byPc.get(pc);
      if (!point) return false;
      seen.add(key);
      const { i, next } = point, { opcode, a, b, c } = i;
      // The generic fast paths can consume the fallback call's register
      // window without running that fallback or naming each register.
      // Do not infer deadness across an implicit argument read.
      if (opcode === Opcode.FASTCALL || opcode === Opcode.FASTPCALL || opcode === Opcode.NATIVECALL) return false;
      // The tail producer's base bounds observation of any *older* scalar.
      // Without a proved base, an open consumer must be treated as a read.
      const olderScalar = slot <= (tailBases.get(pc) ?? proto.maxStackSize);
      if (i.uses.includes(slot) || (olderScalar && (
          (i.call?.argumentCount === "multret" && slot >= a) ||
          (opcode === Opcode.RETURN && b === 0 && slot >= a) ||
          (opcode === Opcode.SETLIST && c === 0 && slot >= b)))) return false;
      if (a === slot && (scalarWrites.has(opcode) || (scalar || constructor) && [Opcode.GETTABLE, Opcode.GETTABLEKS, Opcode.GETTABLEN, Opcode.GETGLOBAL, Opcode.CONCAT].includes(opcode))) continue;
      const known = facts.get(a), moved = facts.get(b);
      for (const def of i.defs) facts.delete(def);
      if (opcode === Opcode.MOVE && moved !== undefined) facts.set(a, moved);
      else if (opcode === Opcode.LOADN) facts.set(a, true);
      else if (opcode === Opcode.LOADB) facts.set(a, b !== 0);
      else if (opcode === Opcode.LOADNIL) facts.set(a, false);
      else if (!preservesTruth.has(opcode)) facts.clear();
      if (truthJump(opcode)) {
        for (const value of [false, true]) {
          if (known !== undefined && known !== value) continue;
          const to = value === (opcode === Opcode.JUMPIF) ? i.jumpTarget : next;
          if (to !== undefined) pending.push([to, new Map(facts).set(a, value)]);
        }
      } else {
        const destinations = new Set(successors(i, next));
        if (isFastCall(opcode) && i.jumpTarget !== undefined) destinations.add(i.jumpTarget);
        for (const to of destinations) pending.push([to, new Map(facts)]);
      }
    }
    return true;
  };
  for (const candidate of candidates) {
    const select = candidate.instructions.at(-1)!, direct = cfg.blocks[candidate.fallthrough!]!.startPc;
    const recurring = select.jumpTarget!;
    const symbols = new Map<string, number>(), knownTruth = new Map<number, boolean>();
    const term = (...atoms: (string | number)[]): number => {
      const key = JSON.stringify(atoms), found = symbols.get(key);
      if (found !== undefined) return found;
      const token = symbols.size + 1; symbols.set(key, token); return token;
    };
    const primitiveNumber = new Set<number>();
    const enumerate = (start: number, frontiers: ReadonlySet<number>): Path[] | undefined => {
      const initial: Path = { values: Array.from({ length: proto.maxStackSize }, (_, r) => -r - 1),
        truth: new Map(), effects: [], history: 0, visited: new Set() };
      const pending: Work[] = [{ pc: start, path: initial }], result: Path[] = [];
      let steps = 0;
      while (pending.length) {
        const { pc, path } = pending.pop()!, { values, truth, effects, visited } = path;
        if (frontiers.has(pc)) { path.end=pc; result.push(path); if (result.length > 12) return; continue; }
        const point = byPc.get(pc);
        if (!point || protectedPc(pc) || ++steps > 256 || visited.has(pc) || effects.length > 32) return;
        visited.add(pc);
        const { i, next } = point, { opcode, a, b, c, d } = i;
        const read = (r: number) => values[r]!;
        const appendEffect = (kind: string, operands: number[]): number => {
          effects.push(JSON.stringify([kind, ...operands]));
          path.history = term("effect-history", path.history, kind, ...operands);
          return path.history;
        };
        const write = (r: number, token: number) => {
          values[r] = token;
          if (captured.includes(r)) appendEffect("write-cell", [r, token]);
        };
        const effect = (kind: string, operands: number[], mayCall = true): number => {
          // Facts across the two copies can conflict only after the same
          // effect history. A similarly positioned but different call is
          // not evidence that two branch conditions are complements.
          const event = appendEffect(kind, operands);
          if (mayCall) for (const r of captured) values[r] = term("cell-after", event, r);
          return term("result", event);
        };
        let target = next;
        switch (opcode) {
          case Opcode.NOP: break;
          case Opcode.LOADN: {
            const v = term("number",d); knownTruth.set(v,true); primitiveNumber.add(v); write(a,v); break;
          }
          case Opcode.LOADNIL: {
            const v = term("nil"); knownTruth.set(v,false); write(a,v); break;
          }
          case Opcode.LOADB: {
            if (!constructor || c !== 0) return;
            const v = term("boolean",b===0?0:1); knownTruth.set(v,b!==0); write(a,v); break;
          }
          case Opcode.LOADK: case Opcode.LOADKX: {
            const v = term("constant", i.constantIndex!), k = proto.constants[i.constantIndex ?? -1];
            if (k?.kind === "number" || k?.kind === "string") knownTruth.set(v,true);
            if (k?.kind === "number") primitiveNumber.add(v);
            else if (k?.kind === "nil") knownTruth.set(v,false);
            else if (k?.kind === "boolean") knownTruth.set(v,k.value);
            write(a,v); break;
          }
          case Opcode.MOVE: write(a, read(b)); break;
          case Opcode.JUMP: target = i.jumpTarget; break;
          case Opcode.JUMPIF: case Opcode.JUMPIFNOT: {
            const condition = read(a);
            let certain = constructor ? knownTruth.get(condition) ?? truth.get(condition) : truth.get(condition);
            if (certain === undefined) {
              const to = opcode === Opcode.JUMPIF ? i.jumpTarget : next;
              if (to === undefined || truth.size > 6) return;
              pending.push({ pc: to, path: { values: values.slice(), truth: new Map(truth).set(condition, true),
                effects: effects.slice(), history: path.history, visited: new Set(visited) } });
              certain = false; truth.set(condition, false);
            }
            target = certain === (opcode === Opcode.JUMPIF) ? i.jumpTarget : next;
            break;
          }
          case Opcode.JUMPIFEQ: case Opcode.JUMPIFNOTEQ: {
            if (!numericRepeat || i.aux===undefined) return;
            const x=read(a),y=read(i.aux);
            // Comparing against a numeric constant cannot invoke __eq.
            if (!primitiveNumber.has(x) && !primitiveNumber.has(y)) return;
            const condition=term("number-equality",Math.min(x,y),Math.max(x,y));
            let choice=truth.get(condition);
            if (choice===undefined) {
              const to=opcode===Opcode.JUMPIFEQ?i.jumpTarget:next;
              if (to===undefined||truth.size>6) return;
              pending.push({pc:to,path:{values:values.slice(),truth:new Map(truth).set(condition,true),
                effects:effects.slice(),history:path.history,visited:new Set(visited)}});
              choice=false;truth.set(condition,false);
            }
            target=choice===(opcode===Opcode.JUMPIFEQ)?i.jumpTarget:next;
            break;
          }
          case Opcode.JUMPIFLE: case Opcode.JUMPIFNOTLE: {
            if (!lengthEntry || i.aux===undefined) return;
            // With unknown operand types this comparison may invoke user
            // code. Match it as an ordered observation, not a pure fact.
            const key=effect("less-or-equal",[read(a),read(i.aux)]);
            if (truth.size>6) return;
            const yes=opcode===Opcode.JUMPIFLE?i.jumpTarget:next;
            if (yes===undefined) return;
            pending.push({pc:yes,path:{values:values.slice(),truth:new Map(truth).set(key,true),
              effects:effects.slice(),history:path.history,visited:new Set(visited)}});
            truth.set(key,false);
            target=opcode===Opcode.JUMPIFLE?next:i.jumpTarget;
            break;
          }
          case Opcode.ADD: {
            if (!numericRepeat) return;
            write(a,effect("plain-add",[read(b),read(c)]));break;
          }
          case Opcode.MUL: write(a, effect("multiply", [read(b), read(c)])); break;
          case Opcode.ADDK: write(a, effect("add", [read(b), term("constant", i.constantIndex!)])); break;
          case Opcode.LENGTH: write(a, effect("length", [read(b)])); break;
          case Opcode.NAMECALL: {
            if (scalar) return;
            const call = next === undefined ? undefined : byPc.get(next)?.i;
            if (call?.opcode !== Opcode.CALL || call.a !== a || call.b < 2 || call.c !== 2) return;
            const receiver = read(b), method = effect("method", [receiver, i.aux!]);
            write(a, method); write(a + 1, receiver); path.nextMethodCall = next; break;
          }
          case Opcode.CALL: {
            if (scalar) return;
            if (b < 2 || c !== 2 || a + b > values.length || path.nextMethodCall !== pc) return;
            path.nextMethodCall = undefined;
            const called = effect("call", Array.from({ length: b }, (_, k) => read(a + k)));
            // Even fixed-result calls can re-use stack storage above the
            // callee. A potential clobber must not erase a difference in
            // the old register value from the equivalence comparison.
            for (let r = a + 1; r < values.length; ++r) values[r] = term("call-slot", called, r, read(r));
            write(a, called); break;
          }
          case Opcode.SETLIST: {
            if (!constructor || !c || c > 9 || b+c-1>values.length || i.aux === undefined) return;
            effect("fixed-list", [read(a), i.aux, ...Array.from({length:c-1},(_,j)=>read(b+j))],false);
            break;
          }
          case Opcode.NEWCLOSURE: {
            if (scalar) return;
            let capturePc = next;
            const pack: number[] = [d]; let refs = 0;
            while (capturePc !== undefined) {
              const cap = byPc.get(capturePc);
              if (cap?.i.opcode !== Opcode.CAPTURE) break;
              if (protectedPc(cap.i.pc) || !cap.i.capture || cap.i.capture.source === a || pack.length > (constructor ? 12 : 1) ||
                cap.i.capture.type !== CaptureType.REF && (!constructor || cap.i.capture.type !== CaptureType.VAL)) return;
              if (cap.i.capture.type === CaptureType.REF) refs++;
              pack.push(cap.i.capture.type,cap.i.capture.source,read(cap.i.capture.source));
              capturePc = cap.next;
            }
            if (!refs || capturePc === undefined) return;
            write(a,effect("ref-closure",pack,false));
            target = capturePc; break;
          }
          case Opcode.NEWTABLE: if (scalar) return; write(a, effect("table", [b, i.aux!], false)); break;
          default: return;
        }
        if (target === undefined) return;
        pending.push({ pc: target, path });
      }
      return result;
    };
    const frontiers: Array<Set<number>>=[];
    if (numericRepeat || lengthEntry) {
      const pos=ops.findIndex(i=>i.pc===recurring), [init,add,number,equality]=ops.slice(pos,pos+4);
      const test=lengthEntry?add:equality;
      if (lengthEntry && (init?.opcode!==Opcode.LENGTH || test?.opcode!==Opcode.JUMPIFNOTLE || test.aux!==init.a)) continue;
      if (!lengthEntry && (pos<0 || !init || add?.opcode!==Opcode.ADD || add.a!==add.b || add.c!==init.a ||
          !number || (test?.opcode!==Opcode.JUMPIFEQ && test?.opcode!==Opcode.JUMPIFNOTEQ) ||
          test.a!==add.a || test.aux!==number.a || ![init,number].every(i=>i.opcode===Opcode.LOADN||
            i.opcode===Opcode.LOADK&&proto.constants[i.constantIndex??-1]?.kind==="number"))) continue;
      if(!test)continue;
      const trim=(start:number|undefined)=>{
        for(let fuel=0; fuel<4 && start!==undefined;fuel++){
          const item=byPc.get(start);
          if(!item||protectedPc(start)) return;
          if(item.i.opcode!==Opcode.JUMP) return start;
          start=item.i.jumpTarget;
        }
      };
      const yes=trim(test.jumpTarget),no=trim(byPc.get(test.pc)?.next);
      if (yes===undefined||no===undefined||yes===no) continue;
      frontiers.push(new Set([yes,no]));
    } else {
      let join = ipdom[candidate.id];
      for (let depth=0; depth<2 && join!==undefined; depth++,join=ipdom[join]) {
        const stop=cfg.blocks[join]?.startPc;
        if(stop!==undefined && stop!==direct && stop!==recurring && stop>select.pc) frontiers.push(new Set([stop]));
      }
    }
    for (const stops of frontiers) {
      // Never collapse copies at an open VM-top boundary. The identical
      // explicit scalar prefix does not establish the identity of an
      // incoming producer or the lifetime of its variable-width pack.
      if ([...stops].some(pc=>{
        const frontier=byPc.get(pc)?.i;
        return frontier?.call?.argumentCount === "multret" || frontier?.call?.resultCount === "multret" ||
          (frontier?.opcode === Opcode.GETVARARGS && frontier.b === 0) ||
          (frontier?.opcode === Opcode.SETLIST && frontier.c === 0) ||
          (frontier?.opcode === Opcode.RETURN && frontier.b === 0);
      })) continue;
      const left = enumerate(direct, stops), right = enumerate(recurring, stops);
      if (!left?.length || !right?.length) continue;
      const scratch = new Map<string, boolean>();
      let matched = false;
      const equivalent = left.every(x => right.every(y => {
        if ([...x.truth].some(([key, value]) => y.truth.has(key) && y.truth.get(key) !== value)) return true;
        matched = true;
        if (x.end===undefined || x.end!==y.end || x.effects.length !== y.effects.length || x.effects.some((e, n) => e !== y.effects[n]) ||
            (!scalar && !x.effects.some(e => e.startsWith('["ref-closure",'))) ||
            (constructor && !x.effects.some(e => e.startsWith('["fixed-list",')))) return false;
        return x.values.every((value, slot) => {
          if (value === y.values[slot]) return true;
          const key=`${x.end}:${slot}`;
          if (!scratch.has(key)) scratch.set(key, scratch.size < (numericRepeat||lengthEntry?6:3) && scratchUnused(x.end!, slot));
          return scratch.get(key)!;
        });
      }));
      if (!matched || !equivalent) continue;
      const code = proto.code.slice();
      code[select.pc] = encodeAd(Opcode.JUMP, 0, recurring - select.pc - 1);
      const instructions = decodeCodeStream(code, proto.constants.length);
      for (const [n, i] of instructions.entries()) i.originalPc = ops[n]!.originalPc ?? i.pc;
      return { ...proto, code, instructions };
    }
  }
  return proto;
}
