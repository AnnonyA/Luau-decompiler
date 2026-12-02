import {hasUnoptimizedLayout} from "./SourceCompilerMode.js";
import { isReservedKeyword } from "../reconstruct/Naming.js";
import { findNaturalLoops, type NaturalLoop } from "../cfg/NaturalLoops.js";
import { computeDominators, computePostDominators } from "../cfg/Dominators.js";
import { findCyclicBlocks } from "../cfg/Cycles.js";
import { buildControlFlowGraph } from "../cfg/ControlFlowGraph.js";
import { splitLoopEntryGuards } from "./LoopEntryGuards.js";
import { layoutControlFlow } from "./ControlFlowLayout.js";
import { decodeCodeStream, type DecodedInstruction } from "./DecodedInstruction.js";
import { CaptureType, encodeAbc, encodeAd, encodeE, isFastCall, Opcode } from "./Opcode.js";
import { lineAt, type BytecodeModule, type LineInfo, type Prototype } from "./Prototype.js";
import type { LuauConstant } from "./Constant.js";

// Facts name VM registers, not source bindings. No heap values or library
// identities enter this lattice: comparisons may otherwise call metamethods.
type Scalar = null | boolean | number | string;
type Facts = Map<number, Scalar>;
const unknown = Symbol("unknown");
type Known = Scalar | typeof unknown;

// Reconstruction may use original debug boundaries to identify a definition.
// A removed load must never lend its name to an earlier surviving register use.
const normalizationSources = new WeakMap<Prototype, Prototype>();
export function normalizationSource(prototype: Prototype): Prototype {
  return normalizationSources.get(prototype) ?? prototype;
}

/** Keep the decoder and public disassembly faithful to the supplied bytes. */
export function normalizeControlFlow(module: BytecodeModule): BytecodeModule {
  const retainValueGuards=hasUnoptimizedLayout(module);
  const prototypes = module.prototypes.map(prototype => {
    const source = hasUnusableLocalDebugInfo(prototype) ? { ...prototype, locals: [] } : prototype;
    const allowSourceGuards = source.lineInfo !== undefined && source.feedback.length === 0 && layoutControlFlow(source) === source;
    const retained = new Set<number>();
    const compact = normalizePrototype(source, module.prototypes, false, allowSourceGuards ? retained : undefined,retainValueGuards);
    const laidOut = layoutControlFlow(compact);
    const normalizedLayout = laidOut === compact ? compact : normalizePrototype(laidOut, module.prototypes);
    const laidOutNormalized = laidOut !== compact && normalizedLayout.locals.length === 0 && normalizedLayout.feedback.length === 0 &&
      normalizedLayout.instructions.some(insn => insn.opcode === Opcode.SETLIST && insn.c === 0)
      ? normalizePrototype(normalizedLayout, module.prototypes, true) : normalizedLayout;
    const shared = factorClosedRepeatGate(factorPrivateConstructorArms(factorRefGuardArms(laidOutNormalized, module.prototypes)), module.prototypes);
    const ready = restoreLiteralFirstWhileTest(shareRepeatParityEntry(shareRefGuardReentry(sharePeeledRepeatContinue(recoverCapturedLoopScratch(threadLiteralLatchEntry(shareStepLessPrepExit(foldStepLessLiteralPrep(shared))))), module.prototypes)));
    const linked = splitLinearOpenConsumer(shareUpvalueLoopHeader(shareKnownFirstRepeatGuard(shareRepeatTableTail(shareNumericLatchTests(linkInvariantNumericGuard(factorOpenVarargArgumentEntries(factorOpenArgumentEntries(linkNumericStepEntries(threadKnownTruthEntries(linkEquivalentNestedGuard(linkSharedCallEntry(ready))), module.prototypes)))))))));
    const normalized = splitLoopEntryGuards(linked);
    if (normalized !== prototype) normalizationSources.set(normalized, normalizationSource(source));
    return normalized;
  });
  return prototypes.some((prototype, index) => prototype !== module.prototypes[index])
    ? { ...module, prototypes } : module;
}

/** Two linear producers may share an open, zero-result consumer. Keep
 * the original fallthrough and put the explicit incoming edge through a
 * private copy of just that call; the rest of the continuation is shared.
 * The VM top and exact instruction order on either path are unchanged. */
function splitLinearOpenConsumer(proto: Prototype): Prototype {
  const last=proto.instructions.at(-1);
  if (proto.locals.length || proto.feedback.length || !last ||
      !(last.opcode===Opcode.RETURN || last.opcode===Opcode.JUMP ||
        last.opcode===Opcode.JUMPBACK || last.opcode===Opcode.JUMPX) ||
      !proto.instructions.some(i=>i.call?.argumentCount==="multret" && i.call.resultCount===0)) return proto;
  const cfg=buildControlFlowGraph(proto), end=proto.code.length;
  const pinned=new Set<number>();
  let highestRef=-1;
  for(const i of proto.instructions){
    if(i.capture?.type===CaptureType.REF)highestRef=Math.max(highestRef,i.capture.source);
    if(i.jumpTarget===end)return proto;
    if(i.jumpTarget===undefined || !(isFastCall(i.opcode) || i.opcode===Opcode.LOADB ||
        i.opcode===Opcode.FINCONSTRUCT)) continue;
    for(let pc=i.pc;pc<=i.jumpTarget;pc++)pinned.add(pc);
  }
  let code:Uint32Array|undefined;
  const appended:number[]=[], sources:number[]=[], linePcs:number[]=[];
  for(const join of cfg.blocks){
    const [sink,next]=join.instructions;
    if(join.unreachable || join.predecessors.length!==2 || !next || next.opcode===Opcode.RETURN ||
       sink?.call?.argumentCount!=="multret" || sink.call.resultCount!==0 ||
       // Rendering as a nested call can read its callee and fixed args
       // before the producer, so none of them may be a captured REF slot.
       sink.a<=highestRef || pinned.has(sink.pc) || pinned.has(next.pc)) continue;
    const preds=join.predecessors.map(id=>cfg.blocks[id]!);
    if(preds.some(b=>b.unreachable || b.successors.length!==1 || b.successors[0]!==join.id)) continue;
    const incoming=preds.find(b=>b.instructions.at(-1)?.opcode===Opcode.JUMP && b.branch===join.id);
    const direct=preds.find(b=>b!==incoming && b.fallthrough===join.id);
    if(!incoming || !direct)continue;
    const jump=incoming.instructions.at(-1)!;
    const producers=[incoming.instructions.at(-2),direct.instructions.at(-1)];
    if(pinned.has(jump.pc) || producers.some(p=>!p || p.a<=sink.a || pinned.has(p.pc) ||
       (p.call?.resultCount!=="multret" && (p.opcode!==Opcode.GETVARARGS || p.b!==0))))continue;
    const copy=end+appended.length, route=copy-jump.pc-1, resume=next.pc-copy-2;
    if(route< -32768 || route>32767 || resume< -32768 || resume>32767 || appended.length>=32)continue;
    code??=proto.code.slice();
    code[jump.pc]=encodeAd(Opcode.JUMP,0,route);
    appended.push(sink.rawWord,encodeAd(Opcode.JUMP,0,resume));
    sources.push(sink.originalPc??sink.pc,next.originalPc??next.pc);
    linePcs.push(sink.pc,next.pc);
  }
  if(!code)return proto;
  const extended=new Uint32Array(end+appended.length);
  extended.set(code);extended.set(appended,end);
  const instructions=decodeCodeStream(extended,proto.constants.length);
  const original=new Map(proto.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
  for(const i of instructions)i.originalPc=i.pc<end?original.get(i.pc):sources[i.pc-end];
  const lineInfo: LineInfo|undefined=proto.lineInfo?{
    lineGapLog2:0,deltas:new Uint8Array(extended.length),
    absolute:Int32Array.from({length:extended.length},(_,i)=>{
      const line=(index:number)=>lineAt(proto,index<end?index:linePcs[index-end]!)??proto.lineDefined;
      return line(i)-(i===0?0:line(i-1));
    }),
  }:undefined;
  return {...proto,code:extended,instructions,lineInfo};
}

/** After opaque instructions are removed, a shared fixed call can still
 * have peeled and restarted copies of its leading register moves.
 * Replace the outside copies with ordinary jumps into one in-cycle copy.
 * The copied operations and all paths to the common continuation agree
 * exactly; this changes the shape used for loop/SSA recovery, not the VM
 * operation order. Keep the other copy's PCs stable for jump metadata. */
function linkSharedCallEntry(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length || proto.instructions.length < 6) return proto;
  const insns = proto.instructions;
  const index = new Map(insns.map((insn, at) => [insn.pc, at]));
  const protectedPcs = new Set<number>();
  for (const insn of insns) {
    if (insn.jumpTarget === undefined || !(isFastCall(insn.opcode) || insn.opcode === Opcode.LOADB ||
        insn.opcode === Opcode.FINCONSTRUCT)) continue;
    for (let pc = insn.pc; pc <= insn.jumpTarget; pc++) protectedPcs.add(pc);
  }
  const measurePrefix = (pc: number | undefined): number | undefined => {
    for (let step = 0; pc !== undefined && step < 8; step++) {
      const at = index.get(pc);
      if (at === undefined || protectedPcs.has(pc)) return undefined;
      const insn = insns[at]!;
      if (insn.opcode === Opcode.JUMP) { pc = insn.jumpTarget; continue; }
      if (insn.opcode === Opcode.NOP) { pc = insns[at + 1]?.pc; continue; }
      if (insn.opcode === Opcode.JUMPBACK || insn.opcode === Opcode.JUMPX) return undefined;
      return pc;
    }
    return undefined;
  };
  type Prefix = {first: DecodedInstruction; second?: DecodedInstruction; join: number};
  const groups = new Map<string, Prefix[]>();
  const add = (first: DecodedInstruction, join: number, second?: DecodedInstruction) => {
    if (join === first.pc || join === second?.pc) return;
    let at: number | undefined = index.get(join)!;
    for (let reg = (second?.a ?? first.a) + 1; at !== undefined && reg <= first.a + 5; reg++) {
      const op = insns[at]!;
      if (op.opcode !== Opcode.MOVE || op.a !== reg) break;
      const next = measurePrefix(insns[at + 1]?.pc);
      at = next === undefined ? undefined : index.get(next);
    }
    if (at === undefined) return;
    const call = insns[at]!;
    if (call.opcode !== Opcode.CALL || call.a !== first.a || call.b <= 1 || call.c !== 2) return;
    const key = [join, first.rawWord, second?.rawWord].join(":");
    const group = groups.get(key);
    if (group) group.push({first, second, join});
    else groups.set(key, [{first, second, join}]);
  };
  for (const [i, first] of insns.entries()) {
    if (first.opcode !== Opcode.MOVE || first.pc === 0 || protectedPcs.has(first.pc)) continue;
    const next = measurePrefix(insns[i + 1]?.pc);
    if (next === undefined) continue;
    add(first, next);
    const secondAt = index.get(next)!;
    const second = insns[secondAt]!;
    if (second.opcode !== Opcode.MOVE || second.a !== first.a + 1) continue;
    const join = measurePrefix(insns[secondAt + 1]?.pc);
    if (join !== undefined) add(first, join, second);
  }
  if (![...groups.values()].some(group => group.length >= 2 && group.length <= 4)) return proto;

  // Work on instruction edges to distinguish a prefix inside another block
  // from a real independently enterable instruction. Drop only ordinary
  // adapters in this proof; the VM polls on JUMPBACK and JUMPX.
  const forward = new Map<number, number[]>(), reverse = new Map<number, number[]>();
  const pending = [0];
  while (pending.length) {
    const pc = pending.pop()!;
    const at = index.get(pc);
    if (at === undefined || forward.has(pc)) continue;
    const targets = successors(insns[at]!, insns[at + 1]?.pc);
    forward.set(pc, targets);
    for (const target of targets) {
      const parents = reverse.get(target);
      if (parents) parents.push(pc);
      else reverse.set(target, [pc]);
      pending.push(target);
    }
  }
  const solePrefix = (start: DecodedInstruction, target: number): boolean => {
    let pc = insns[index.get(start.pc)! + 1]?.pc, previous = start.pc;
    for (let step = 0; pc !== undefined && step < 8; step++) {
      if (pc === target) return true;
      const parents = reverse.get(pc);
      if (parents?.length !== 1 || parents[0] !== previous) return false;
      const op = insns[index.get(pc)!]!;
      if (op.opcode !== Opcode.JUMP && op.opcode !== Opcode.NOP) return false;
      previous = pc;
      pc = forward.get(pc)?.[0];
    }
    return false;
  };
  for (const group of groups.values()) {
    if (group.length < 2 || group.length > 4 || group.some(entry => !forward.has(entry.first.pc) ||
        (entry.second !== undefined && (!solePrefix(entry.first, entry.second.pc) ||
          reverse.get(entry.second.pc)?.length !== 1)) ||
        !solePrefix(entry.second ?? entry.first, entry.join))) continue;
    const join = group[0]!.join;
    if (reverse.get(join)?.length !== group.length) continue;
    const closure = new Set<number>(), scan = [join];
    while (scan.length && closure.size < 512) {
      const pc = scan.pop()!;
      if (closure.has(pc)) continue;
      closure.add(pc);
      scan.push(...(forward.get(pc) ?? []));
    }
    if (scan.length) continue;
    const internal = group.filter(path => closure.has(path.first.pc));
    if (internal.length !== 1) continue;
    const inside = internal[0]!.first, external = group.filter(path => path.first !== inside);
    const destinations = external.map(({first}) => ({pc: first.pc, offset: inside.pc - first.pc - 1}));
    if (destinations.some(({offset}) => offset < -32768 || offset > 32767)) continue;
    const code = proto.code.slice();
    for (const {pc, offset} of destinations) code[pc] = encodeAd(Opcode.JUMP, 0, offset);
    const instructions = decodeCodeStream(code, proto.constants.length);
    for (const [i, insn] of instructions.entries()) insn.originalPc = insns[i]!.originalPc ?? insns[i]!.pc;
    return {...proto, code, instructions};
  }
  return proto;
}

/** Share exact pretests of an irreducible inner loop before either test
 * forks into the same ordered pair. Analyze one enclosing iterator
 * activation: traversing its next iteration can make the peeled entrance
 * look incorrectly like part of the inner cycle. */
function linkEquivalentNestedGuard(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length || proto.instructions.length < 10) return proto;
  const insns = proto.instructions;
  if (!insns.some(i => i.opcode === Opcode.FORNLOOP || i.opcode === Opcode.FORGLOOP)) return proto;
  const index = new Map(insns.map((insn, at) => [insn.pc, at]));
  const windows = new Set<number>();
  for (const insn of insns) {
    if (insn.jumpTarget === undefined || !(isFastCall(insn.opcode) || insn.opcode === Opcode.LOADB ||
        insn.opcode === Opcode.FINCONSTRUCT)) continue;
    for (let pc = insn.pc; pc <= insn.jumpTarget; pc++) windows.add(pc);
  }
  const plain = (start: number): number => {
    let pc = start;
    for (let i = 0; i < 6; i++) {
      const at = index.get(pc);
      if (at === undefined || windows.has(pc)) return -1;
      const insn = insns[at]!;
      if (insn.opcode === Opcode.JUMP) { pc = insn.jumpTarget!; continue; }
      if (insn.opcode === Opcode.JUMPBACK || insn.opcode === Opcode.JUMPX) return -1;
      if (insn.opcode === Opcode.NOP) { pc = insns[at + 1]?.pc ?? -1; continue; }
      return pc;
    }
    return -1;
  };
  type Guard = {pc: number; cmp: number; left: number; right: number};
  const guards = new Map<string, Guard[]>();
  for (const [at, load] of insns.entries()) {
    if ((load.opcode !== Opcode.LOADK && load.opcode !== Opcode.LOADN) || load.pc === 0 || windows.has(load.pc)) continue;
    const cmp = insns[at + 1];
    if (cmp?.opcode !== Opcode.JUMPIFLE || cmp.a !== load.a || cmp.jumpTarget === undefined || windows.has(cmp.pc)) continue;
    const left = plain(insns[at + 2]?.pc ?? -1), right = plain(cmp.jumpTarget);
    if (left < 0 || right < 0 || left === right) continue;
    const key = [load.rawWord, cmp.a, cmp.aux, left, right].join(":");
    const group = guards.get(key);
    const candidate = {pc: load.pc, cmp: cmp.pc, left, right};
    if (group) group.push(candidate);
    else guards.set(key, [candidate]);
  }
  if (![...guards.values()].some(x => x.length === 2)) return proto;
  const forward = new Map<number, number[]>(), incoming = new Map<number, number[]>(), bounded = new Map<number, number[]>();
  const pending = [0];
  while (pending.length) {
    const pc = pending.pop()!, i = index.get(pc);
    if (i === undefined || forward.has(pc)) continue;
    const insn = insns[i]!;
    const targets = successors(insn, insns[i + 1]?.pc);
    forward.set(pc, targets);
    if (insn.opcode !== Opcode.FORNLOOP && insn.opcode !== Opcode.FORGLOOP) bounded.set(pc, targets);
    for (const next of targets) {
      const previous = incoming.get(next);
      if (previous) previous.push(pc);
      else incoming.set(next, [pc]);
      pending.push(next);
    }
  }
  const reach = (start: number): Set<number> | undefined => {
    const seen = new Set<number>(), todo = [start];
    while (todo.length && seen.size < 256) {
      const pc = todo.pop()!;
      if (seen.has(pc)) continue;
      seen.add(pc);
      todo.push(...(bounded.get(pc) ?? []));
    }
    return todo.length ? undefined : seen;
  };
  for (const group of guards.values()) {
    if (group.length !== 2 || group.some(g => !forward.has(g.pc) || incoming.get(g.cmp)?.length !== 1 ||
        incoming.get(g.cmp)?.[0] !== g.pc)) continue;
    const a = group[0]!, b = group[1]!;
    const left = reach(a.left), right = reach(a.right);
    if (!left || !right) continue;
    const aCycles = left.has(a.pc) && right.has(a.pc), bCycles = left.has(b.pc) && right.has(b.pc);
    if (aCycles === bCycles) continue;
    const [inside, outside] = aCycles ? [a, b] : [b, a];
    if (left.has(outside.pc) || right.has(outside.pc)) continue;
    const offset = inside.pc - outside.pc - 1;
    if (offset < -32768 || offset > 32767) continue;
    const code = proto.code.slice();
    code[outside.pc] = encodeAd(Opcode.JUMP, 0, offset);
    const instructions = decodeCodeStream(code, proto.constants.length);
    for (const [i, insn] of instructions.entries()) insn.originalPc = insns[i]!.originalPc ?? insns[i]!.pc;
    return {...proto, code, instructions};
  }
  return proto;
}

/** Re-enter one closure/guard packet after each repeat's close, but do
 * not close the first activation's cells on the peeled entry. */
function shareRefGuardReentry(proto: Prototype, prototypes: readonly Prototype[]): Prototype {
  if (proto.locals.length || proto.feedback.length ||
      !proto.instructions.some(i=>i.opcode===Opcode.CLOSEUPVALS)) return proto;
  const cfg=buildControlFlowGraph(proto);
  const pinned=new Set<number>();
  for(const i of proto.instructions){
    if(i.jumpTarget!==undefined && (isFastCall(i.opcode)||i.opcode===Opcode.FINCONSTRUCT||i.opcode===Opcode.LOADB))
      for(let pc=i.pc;pc<=i.jumpTarget;pc++) pinned.add(pc);
  }
  const route=(id:number|undefined):number|undefined=>{
    const seen=new Set<number>();
    while(id!==undefined && !seen.has(id) && seen.size<5){
      const b=cfg.blocks[id]!;
      if(b.unreachable)return undefined;
      if(b.successors.length!==1 || !b.instructions.every(i=>i.opcode===Opcode.JUMP || i.opcode===Opcode.NOP))return id;
      seen.add(id); id=b.successors[0];
    }
    return undefined;
  };
  const packet=(b:(typeof cfg.blocks)[number])=>{
    if(b.unreachable || b.successors.length!==2)return undefined;
    const ops=b.instructions.slice(-5);
    const [move,make,capture,lookup,guard]=ops;
    if(move?.opcode!==Opcode.MOVE || move.a===move.b || make?.opcode!==Opcode.NEWCLOSURE ||
       make.a===move.a || make.a===move.b || capture?.opcode!==Opcode.CAPTURE ||
       capture.capture?.type!==CaptureType.REF || capture.capture.source!==move.a ||
       prototypes[proto.childProtoIds[make.d]??-1]?.numUpvalues!==1 ||
       (lookup?.opcode!==Opcode.GETIMPORT && lookup?.opcode!==Opcode.GETGLOBAL) ||
       [move.a,move.b,make.a].includes(lookup.a) ||
       (guard?.opcode!==Opcode.JUMPIF && guard?.opcode!==Opcode.JUMPIFNOT) || guard.a!==lookup.a ||
       ops.some(i=>pinned.has(i.pc))) return undefined;
    const yes=route(b.branch),no=route(b.fallthrough);
    if(yes===undefined || no===undefined || yes===no)return undefined;
    return {b,move,key:[...ops.slice(0,-1).flatMap(i=>[i.rawWord,i.aux]),guard.opcode,guard.a,yes,no].join(':')};
  };
  let dom:ReturnType<typeof computeDominators>|undefined;
  const packets=cfg.blocks.flatMap(b=>{const p=packet(b);return p?[p]:[];});
  for(const target of packets){
    const close=target.b.instructions[0];
    if(target.b.instructions.length!==6 || close?.opcode!==Opcode.CLOSEUPVALS ||
       close.a!==target.move.a || target.b.predecessors.length!==1)continue;
    // The repeat test reads this exact reference cell before the backedge.
    const latch=cfg.blocks[target.b.predecessors[0]!]!;
    const test=latch.instructions.at(-1);
    if(latch.successors.length!==2 || !test?.uses.includes(close.a))continue;
    dom??=computeDominators(cfg);
    const candidates=packets.filter(source=>source!==target && source.key===target.key &&
      source.b.instructions.length>5 && dom!.dominates(source.b.id,latch.id) &&
      !dom!.dominates(target.b.id,source.b.id));
    if(candidates.length!==1)continue;
    const from=candidates[0]!,offset=target.move.pc-from.move.pc-1;
    if(offset< -32768 || offset>32767)continue;
    const code=proto.code.slice();
    code.fill(0,from.move.pc,from.b.endPc);
    code[from.move.pc]=encodeAd(Opcode.JUMP,0,offset);
    const instructions=decodeCodeStream(code,proto.constants.length);
    const origin=new Map(proto.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
    for(const i of instructions)i.originalPc=origin.get(i.pc);
    return {...proto,code,instructions};
  }
  return proto;
}

/** Fold two physically identical counter and divisor setup packets
 * into the real repeat entry while leaving the polling backedge intact. */
function shareRepeatParityEntry(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length || !proto.instructions.some(i => i.opcode === Opcode.MOD || i.opcode === Opcode.MODK))
    return proto;
  const cfg = buildControlFlowGraph(proto);
  let dom: ReturnType<typeof computeDominators> | undefined;
  const pinned = new Set<number>();
  for (const i of proto.instructions) if (i.jumpTarget !== undefined &&
      (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT))
    for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
  let code: Uint32Array | undefined;
  for (const guard of cfg.blocks) {
    // The divisor may already be loaded in the shared guard, rather
    // than being duplicated alongside each counter update.
    const sharedDiv = guard.instructions[0]?.opcode === Opcode.LOADK ? guard.instructions[0] : undefined;
    const mod = guard.instructions[sharedDiv ? 1 : 0], preds=guard.predecessors.filter(id=>!cfg.blocks[id]!.unreachable);
    if (guard.unreachable || (mod?.opcode !== Opcode.MOD && mod?.opcode !== Opcode.MODK) || preds.length !== 2) continue;
    const proof = (id: number) => {
      const b=cfg.blocks[id]!;
      if (b.successors.length !== 1 || b.successors[0] !== guard.id) return undefined;
      let n=b.instructions.length;
      while (n > 0 && (b.instructions[n-1]!.opcode === Opcode.JUMP || b.instructions[n-1]!.opcode === Opcode.NOP)) n--;
      if(mod.opcode===Opcode.MODK){
        const inc=b.instructions[n-1];
        if(sharedDiv || inc?.opcode!==Opcode.ADDK || inc.a!==inc.b || inc.a!==mod.b ||
           proto.constants[mod.c]?.kind!=="number" || proto.constants[inc.c]?.kind!=="number" ||
           pinned.has(mod.pc) || b.instructions.slice(n-1).some(i=>pinned.has(i.pc)))return undefined;
        return {id,start:inc.pc,key:String(inc.rawWord)};
      }
      const count=sharedDiv ? 2 : 3;
      const x=b.instructions[n-count], inc=b.instructions[n-count+1], div=sharedDiv ?? b.instructions[n-1];
      if (x?.opcode!==Opcode.LOADK || inc?.opcode!==Opcode.ADD || div?.opcode!==Opcode.LOADK ||
          inc.a!==inc.b || inc.a!==mod.b || inc.c!==x.a || x.a===inc.a ||
          div.a!==mod.c || div.a===inc.a || proto.constants[x.d]?.kind!=="number" ||
          proto.constants[div.d]?.kind!=="number" || (sharedDiv && (pinned.has(sharedDiv.pc) || pinned.has(mod.pc))) ||
          b.instructions.slice(n-count).some(i=>pinned.has(i.pc))) return undefined;
      return {id,start:x.pc,key:[x.rawWord,inc.rawWord,div.rawWord].join(":")};
    };
    const a=proof(preds[0]!), b=proof(preds[1]!);
    if (!a || !b || a.key!==b.key) continue;
    dom ??= computeDominators(cfg);
    const first=dom.dominates(a.id,b.id) ? a : dom.dominates(b.id,a.id) ? b : undefined;
    const copy=first===a ? b : first===b ? a : undefined;
    if (!first || !copy || cfg.blocks[copy.id]!.startPc!==copy.start ||
        !cfg.blocks[first.id]!.predecessors.some(id => {
          const last=cfg.blocks[id]!.instructions.at(-1);
          return dom!.dominates(first.id,id) && last?.opcode===Opcode.JUMPBACK && last.jumpTarget===first.start;
        })) continue;
    const offset=first.start-copy.start-1;
    if(offset<-32768 || offset>32767) continue;
    code??=proto.code.slice();
    code.fill(0,copy.start,cfg.blocks[copy.id]!.endPc);
    code[copy.start]=encodeAd(Opcode.JUMP,0,offset);
  }
  if (!code) return proto;
  const old=new Map(proto.instructions.map(i=>[i.pc,i]));
  const instructions=decodeCodeStream(code,proto.constants.length);
  for (const i of instructions) i.originalPc=old.get(i.pc)?.originalPc??i.pc;
  return {...proto,code,instructions};
}

/** Rejoin a peeled update/continue guard only when both copies use the
 * same register and enter the same ordered paths of the same repeat test. */
function sharePeeledRepeatContinue(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length || !proto.instructions.some(i => i.opcode === Opcode.JUMPXEQKN))
    return proto;
  const cfg = buildControlFlowGraph(proto);
  const pinned = new Set<number>();
  for (const i of proto.instructions) if (i.jumpTarget !== undefined &&
      (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT))
    for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
  const ordinary = (id: number | undefined): number | undefined => {
    for (let n=0; n<5 && id!==undefined; n++) {
      const b=cfg.blocks[id]!;
      if (!b.instructions.every(i=>i.opcode===Opcode.NOP || i.opcode===Opcode.JUMP)) return id;
      if (b.successors.length!==1 || b.instructions.some(i=>pinned.has(i.pc))) return undefined;
      id=b.successors[0];
    }
    return undefined;
  };
  type Lane = {id:number; update:DecodedInstruction; gate:DecodedInstruction; repeat:number; step:number};
  const groups=new Map<string,Lane[]>();
  for (const b of cfg.blocks) {
    const update=b.instructions.at(-2), gate=b.instructions.at(-1);
    if (b.unreachable || gate?.opcode!==Opcode.JUMPXEQKN || !update ||
        (update.opcode!==Opcode.ADDK && update.opcode!==Opcode.SUBK) || update.a!==update.b ||
        update.a!==gate.a || pinned.has(update.pc) || pinned.has(gate.pc)) continue;
    const taken=ordinary(b.branch), fall=ordinary(b.fallthrough);
    if (taken===undefined || fall===undefined || taken===fall) continue;
    const test=cfg.blocks[taken]!, compare=test.instructions.at(-1);
    if (!compare || (compare.opcode!==Opcode.JUMPIFLE && compare.opcode!==Opcode.JUMPIFNOTLT) ||
        (compare.aux!==gate.a && compare.a!==gate.a)) continue;
    const step=ordinary(test.fallthrough);
    if (step===undefined || step===taken || step===fall) continue;
    const key=[update.rawWord,gate.opcode,gate.a,gate.aux,fall,taken].join(":");
    const group=groups.get(key)??[];
    group.push({id:b.id,update,gate,repeat:taken,step});
    groups.set(key,group);
  }
  let code:Uint32Array|undefined;
  for (const group of groups.values()) {
    if (group.length!==2) continue;
    const repeated=group.find(lane=>lane.id===lane.step);
    const first=group.find(lane=>lane.id!==lane.step);
    if (!first || !repeated || cfg.blocks[repeated.id]!.startPc!==repeated.update.pc ||
        cfg.blocks[repeated.id]!.predecessors.some(id=>id!==repeated.repeat && !cfg.blocks[id]!.unreachable)) continue;
    const offset=first.update.pc-repeated.update.pc-1;
    if(offset<-32768 || offset>32767) continue;
    code??=proto.code.slice();
    code[repeated.update.pc]=encodeAd(Opcode.JUMP,0,offset);
    code.fill(0,repeated.update.pc+1,repeated.gate.pc+repeated.gate.width);
  }
  if(!code) return proto;
  const old=new Map(proto.instructions.map(i=>[i.pc,i]));
  const instructions=decodeCodeStream(code,proto.constants.length);
  for(const i of instructions) i.originalPc=old.get(i.pc)?.originalPc??i.pc;
  return {...proto,code,instructions};
}

/** A peeled repeat can enter a copied table append instead of the actual
 * loop body. A byte-identical suffix with the same continuation
 * is one packet: reuse the cyclic copy without moving the append earlier. */
function shareRepeatTableTail(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length || !proto.instructions.some(i=>i.opcode===Opcode.SETTABLE)) return proto;
  const cfg=buildControlFlowGraph(proto), pinned=new Set<number>();
  for (const i of proto.instructions) {
    if (i.jumpTarget===undefined || !(isFastCall(i.opcode) || i.opcode===Opcode.LOADB ||
        i.opcode===Opcode.FINCONSTRUCT)) continue;
    for(let pc=i.pc;pc<=i.jumpTarget;pc++) pinned.add(pc);
  }
  const reach=(from:number,to:number):boolean|undefined=>{
    const pending=[from],seen=new Set<number>();
    while(pending.length){
      const id=pending.pop()!;
      if(id===to)return true;
      if(seen.has(id))continue;
      if(seen.size>=64)return undefined;
      seen.add(id);
      pending.push(...cfg.blocks[id]!.successors);
    }
    return false;
  };
  type Packet={block:number;first:number;end:number;next:number;whole:boolean;latchPrefix:boolean};
  const groups=new Map<string,Packet[]>();
  for(const b of cfg.blocks){
    if(b.unreachable || b.successors.length!==1)continue;
    const terminal=b.instructions.at(-1);
    const explicit=terminal?.opcode===Opcode.JUMP;
    if(!explicit && b.fallthrough===undefined)continue;
    const effects=b.instructions.slice(0,explicit?-1:undefined);
    const [add,literal,store]=effects.slice(-3);
    let width=0,latchPrefix=false;
    if(add && literal?.opcode===Opcode.LOADK && store?.opcode===Opcode.SETTABLE &&
       add.a===store.c && literal.a===store.a){
      if(add.opcode===Opcode.ADDK)width=3;
      else if(add.opcode===Opcode.ADD){
        // O0 can materialize the numeric ingredient and the length before ADD.
        const number=effects.at(-4), length=effects.at(-5);
        if(number?.opcode===Opcode.LOADK && number.a===add.c &&
           length?.opcode===Opcode.LENGTH && length.a===add.b && length.b===store.b &&
           typeof constant(proto.constants[number.d])==="number")width=5;
      }
    } else {
      // A split append may share the store already; its two entries still
      // compute identical iteration increments and read the same length.
      latchPrefix=true;
      const maybe=effects.at(-1);
      const count=maybe?.opcode===Opcode.LOADK ? 1 : 0;
      const len=effects.at(-1-count), update=effects.at(-2-count), step=effects.at(-3-count);
      if(len?.opcode===Opcode.LENGTH && update && update.a===update.b && update.a!==len.a){
        if(update.opcode===Opcode.ADDK)width=2+count;
        else if(update.opcode===Opcode.ADD && step?.opcode===Opcode.LOADK && step.a===update.c &&
            typeof constant(proto.constants[step.d])==="number")width=3+count;
      }
    }
    if(!width){
      // A peeled arm can also prepare the key/value before the shared
      // store. Confirm its inputs are exactly the prepared registers.
      const [one,update,len,offset,key,item]=effects.slice(-6);
      const sink=cfg.blocks[b.successors[0]!]!.instructions[0];
      if(sink?.opcode===Opcode.SETTABLE && one?.opcode===Opcode.LOADK &&
        update?.opcode===Opcode.ADD && update.a===update.b && update.c===one.a &&
        len?.opcode===Opcode.LENGTH && len.a!==update.a && len.b===sink.b &&
        offset?.opcode===Opcode.LOADK && key?.opcode===Opcode.ADD &&
        key.a===sink.c && key.b===len.a && key.c===offset.a &&
        item?.opcode===Opcode.LOADK && item.a===sink.a &&
        typeof constant(proto.constants[one.d])==="number" &&
        typeof constant(proto.constants[offset.d])==="number"){
        width=6;
        latchPrefix=true;
      }
    }
    if(!width)continue;
    const packet=effects.slice(-width), first=packet[0]!;
    if(packet.some(i=>pinned.has(i.pc)) || (explicit && pinned.has(terminal!.pc)))continue;
    const next=b.successors[0]!;
    const key=packet.map(i=>i.rawWord).join(':')+':'+next;
    const group=groups.get(key)??[];
    group.push({block:b.id,first:first.pc,end:b.endPc,next,whole:first.pc===b.startPc,latchPrefix});
    groups.set(key,group);
  }
  let code:Uint32Array|undefined;
  for(const group of groups.values()){
    if(group.length<2||group.length>8)continue;
    const cyclic=group.filter(p=>p.whole && (!p.latchPrefix || cfg.blocks[p.block]!.predecessors.some(id=>
      cfg.blocks[id]!.instructions.at(-1)?.opcode===Opcode.JUMPBACK)) && reach(p.next,p.block)===true);
    if(cyclic.length!==1)continue;
    const chosen=cyclic[0]!;
    for(const source of group){
      if(source===chosen || reach(chosen.next,source.block)!==false)continue;
      const offset=chosen.first-source.first-1;
      if(offset< -32768 || offset>32767)continue;
      code??=proto.code.slice();
      code.fill(0,source.first,source.end);
      code[source.first]=encodeAd(Opcode.JUMP,0,offset);
    }
  }
  if(!code)return proto;
  const instructions=decodeCodeStream(code,proto.constants.length);
  const original=new Map(proto.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
  for(const i of instructions)i.originalPc=original.get(i.pc);
  return {...proto,code,instructions};
}

/** A latch can reread the same upvalue before reentering the condition.
 * Share the actual loop header's exact read with that latch instead of
 * creating two apparent loops that break out of each other's body. */
function shareUpvalueLoopHeader(proto: Prototype): Prototype {
  if(proto.locals.length || proto.feedback.length ||
     !proto.instructions.some(i=>i.opcode===Opcode.JUMPBACK))return proto;
  const cfg=buildControlFlowGraph(proto);
  let dom:ReturnType<typeof computeDominators>|undefined;
  const pinned=new Set<number>();
  for(const i of proto.instructions){
    if(i.jumpTarget!==undefined && (isFastCall(i.opcode)||i.opcode===Opcode.FINCONSTRUCT||i.opcode===Opcode.LOADB))
      for(let pc=i.pc;pc<=i.jumpTarget;pc++)pinned.add(pc);
  }
  let code:Uint32Array|undefined;
  for(const head of cfg.blocks){
    const [read,adapter,extra]=head.instructions;
    if(head.unreachable || head.successors.length!==1 || read?.opcode!==Opcode.GETUPVAL ||
       (adapter && adapter.opcode!==Opcode.JUMP) || extra ||
       head.instructions.some(i=>pinned.has(i.pc)) ||
       !head.predecessors.some(id=>cfg.blocks[id]!.instructions.at(-1)?.opcode===Opcode.JUMPBACK))continue;
    const check=cfg.blocks[head.successors[0]!]!;
    const test=check.instructions.at(-1);
    if(check.successors.length!==2 || !test?.uses.includes(read.a) ||
       check.instructions.slice(0,-1).some(i=>i.defs.includes(read.a)))continue;
    dom??=computeDominators(cfg);
    for(const id of check.predecessors){
      const tail=cfg.blocks[id]!;
      if(tail===head || tail.unreachable || tail.successors.length!==1 ||
         tail.instructions.length!==2 || tail.instructions[0]!.rawWord!==read.rawWord ||
         tail.instructions[1]!.opcode!==Opcode.JUMP || tail.instructions.some(i=>pinned.has(i.pc)) ||
         !dom.dominates(head.id,tail.id))continue;
      const offset=read.pc-tail.startPc-1;
      if(offset< -32768 || offset>32767)continue;
      code??=proto.code.slice();
      code.fill(0,tail.startPc,tail.endPc);
      code[tail.startPc]=encodeAd(Opcode.JUMP,0,offset);
    }
  }
  if(!code)return proto;
  const instructions=decodeCodeStream(code,proto.constants.length);
  const old=new Map(proto.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
  for(const i of instructions)i.originalPc=old.get(i.pc);
  return {...proto,code,instructions};
}

/** A peeled first trip may skip an equality test already decidable from
 * its literal setup. Send that entry to the real cyclic test only when
 * it is guaranteed to select the same successor without touching data. */
export function restoreLiteralFirstWhileTest(proto:Prototype):Prototype {
  if(proto.locals.length || proto.feedback.length || !proto.instructions.some(i=>i.opcode===Opcode.JUMPBACK))return proto;
  const cfg=buildControlFlowGraph(proto), cyclic=findCyclicBlocks(cfg);
  const protectedPcs=new Set<number>(), refs=new Set<number>();
  for(const i of proto.instructions){
    if(i.capture?.type===CaptureType.REF)refs.add(i.capture.source);
    if(i.jumpTarget!==undefined && (isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT))
      for(let pc=i.pc;pc<=i.jumpTarget;pc++)protectedPcs.add(pc);
  }
  const skip=(n:number|undefined):number|undefined=>{
    const seen=new Set<number>();
    while(n!==undefined && !seen.has(n) && seen.size<5){
      const b=cfg.blocks[n]!;
      if(b.unreachable)return undefined;
      if(b.successors.length!==1 || !b.instructions.every(i=>i.opcode===Opcode.JUMP||i.opcode===Opcode.NOP))return n;
      seen.add(n);n=b.successors[0];
    }
    return undefined;
  };
  // A register comparison may have materialized its numeric literal in a
  // scratch slot instead of encoding the constant in the branch. Adding
  // that write is safe only if the previous value cannot be read before
  // a real overwrite on any path from the selected successor.
  const deadOnEntry=(id:number,reg:number):boolean=>{
    const pending=[id], seen=new Set<number>();
    let budget=480;
    while(pending.length){
      const b=cfg.blocks[pending.pop()!]!;
      if(seen.has(b.id))continue;
      seen.add(b.id);
      let killed=false;
      let previous:DecodedInstruction|undefined;
      for(const i of b.instructions){
        if(--budget<0 || i.uses.includes(reg) ||
           (i.capture && i.capture.type!==CaptureType.UPVAL && i.capture.source===reg) ||
           i.opcode===Opcode.NATIVECALL || i.opcode===Opcode.BREAK || isFastCall(i.opcode))return false;
        const open=i.call?.argumentCount==="multret" ? i.a+1 :
          i.opcode===Opcode.RETURN && i.b===0 ? i.a :
          i.opcode===Opcode.SETLIST && i.c===0 ? i.b : undefined;
        // A fresh adjacent pack either writes the slot itself or ends before
        // it. Only its fixed prefix could observe the older scratch value.
        if(open!==undefined && open<=reg && (!previous || previous.a<open || previous.a>reg ||
           (previous.call?.resultCount!=="multret" && (previous.opcode!==Opcode.GETVARARGS || previous.b!==0))))return false;
        if(i.defs.includes(reg) && i.call?.resultCount!=="multret" &&
           !(i.opcode===Opcode.GETVARARGS && i.b===0)){
          if(i.opcode!==Opcode.LOADK && i.opcode!==Opcode.LOADKX &&
             i.opcode!==Opcode.LOADN && i.opcode!==Opcode.LOADNIL &&
             (i.opcode!==Opcode.LOADB || i.c!==0))return false;
          killed=true; break;
        }
        previous=i;
      }
      if(!killed)pending.push(...b.successors);
    }
    return true;
  };
  const guards=cfg.blocks.flatMap<{
    b:(typeof cfg.blocks)[number]; test:DecodedInstruction; scratch?:{slot:number;value:number};
  }>(b=>{
    const test=b.instructions.at(-1)!;
    if(b.unreachable || !cyclic.has(b.id) || refs.has(test.a) ||
       b.instructions.some(i=>protectedPcs.has(i.pc)) ||
       !b.predecessors.some(id=>cfg.blocks[id]!.instructions.at(-1)?.opcode===Opcode.JUMPBACK))return [];
    if(b.instructions.length===1 && test.opcode===Opcode.JUMPXEQKN)return [{b,test}];
    const load=b.instructions[0]!;
    if(b.instructions.length!==2 || (test.opcode!==Opcode.JUMPIFEQ && test.opcode!==Opcode.JUMPIFNOTEQ) ||
       (load.opcode!==Opcode.LOADK && load.opcode!==Opcode.LOADN) || test.a===load.a ||
       test.aux!==load.a || refs.has(load.a))return [];
    const value=resultOf(load,new Map(),proto);
    if(typeof value!=="number")return [];
    return [{b,test,scratch:{slot:load.a,value}}];
  });
  if(!guards.length)return proto;
  let code:Uint32Array|undefined;
  for(const entry of cfg.blocks){
    if(entry.unreachable || cyclic.has(entry.id) || entry.successors.length!==1)continue;
    const [a,b,jump]=entry.instructions.slice(-3);
    if(!a || !b || jump?.opcode!==Opcode.JUMP || protectedPcs.has(jump.pc) ||
       (a.opcode!==Opcode.LOADK && a.opcode!==Opcode.LOADN) ||
       (b.opcode!==Opcode.LOADK && b.opcode!==Opcode.LOADN) || a.a===b.a)continue;
    const first=resultOf(a,new Map(),proto), second=resultOf(b,new Map(),proto);
    if(typeof first!=="number" || typeof second!=="number")continue;
    const dest=skip(entry.successors[0]);
    if(dest===undefined || !cyclic.has(dest))continue;
    const facts:Facts=new Map([[a.a,first],[b.a,second]]);
    const matching=guards.filter(g=>{
      if(!facts.has(g.test.a))return false;
      const inputs=g.scratch ? new Map(facts).set(g.scratch.slot,g.scratch.value) : facts;
      const result=branchOf(g.test,inputs,proto);
      return result!==undefined && dest===skip(result?g.b.branch:g.b.fallthrough) &&
        dest!==skip(result?g.b.fallthrough:g.b.branch) && (!g.scratch || deadOnEntry(dest,g.scratch.slot));
    });
    if(matching.length!==1)continue;
    const off=matching[0]!.b.startPc-jump.pc-1;
    if(off< -32768||off>32767)continue;
    code??=proto.code.slice();code[jump.pc]=encodeAd(Opcode.JUMP,0,off);
  }
  if(!code)return proto;
  const instructions=decodeCodeStream(code,proto.constants.length);
  for(const [n,i] of instructions.entries())i.originalPc=proto.instructions[n]!.originalPc??i.pc;
  return {...proto,code,instructions};
}

/** The first repeat iteration may bypass a guard that is false for its
 * literal initial counter. Restore the common update/guard without adding
 * effects on that lane: the extra numeric compare takes the same path and
 * its scratch value is overwritten immediately. */
function shareKnownFirstRepeatGuard(proto: Prototype): Prototype {
  if(proto.locals.length || proto.feedback.length || !proto.instructions.some(i=>i.opcode===Opcode.JUMPIFEQ))return proto;
  const cfg=buildControlFlowGraph(proto);
  const pinned=new Set<number>(), refs=new Set<number>();
  for(const i of proto.instructions){
    if(i.capture?.type===CaptureType.REF)refs.add(i.capture.source);
    if(i.jumpTarget!==undefined && (isFastCall(i.opcode)||i.opcode===Opcode.FINCONSTRUCT||i.opcode===Opcode.LOADB))
      for(let pc=i.pc;pc<=i.jumpTarget;pc++)pinned.add(pc);
  }
  const hop=(id:number|undefined):number|undefined=>{
    const seen=new Set<number>();
    while(id!==undefined && !seen.has(id) && seen.size<8){
      const b=cfg.blocks[id]!;
      if(b.instructions.every(i=>i.opcode===Opcode.JUMP || i.opcode===Opcode.NOP) && b.successors.length===1){
        seen.add(id); id=b.successors[0]; continue;
      }
      return id;
    }
    return undefined;
  };
  const reach=(from:number,to:number):boolean=>{
    const todo=[from],seen=new Set<number>();
    while(todo.length && seen.size<64){
      const id=todo.pop()!;
      if(id===to)return true;
      if(seen.has(id))continue;
      seen.add(id); todo.push(...cfg.blocks[id]!.successors);
    }
    return false;
  };
  let code:Uint32Array|undefined;
  for(const guard of cfg.blocks){
    const [one,inc,value,test]=guard.instructions;
    if(guard.unreachable || guard.instructions.length!==4 || guard.successors.length!==2 ||
       one?.opcode!==Opcode.LOADK || inc?.opcode!==Opcode.ADD || inc.a!==inc.b || inc.c!==one.a || inc.a===one.a ||
       value?.opcode!==Opcode.LOADK || value.a!==one.a || test?.opcode!==Opcode.JUMPIFEQ ||
       test.a!==inc.a || test.aux!==value.a || refs.has(inc.a) || refs.has(one.a) ||
       guard.instructions.some(i=>pinned.has(i.pc)))continue;
    const step=constant(proto.constants[one.d]), comparison=constant(proto.constants[value.d]);
    const active=hop(guard.fallthrough), skipped=hop(guard.branch);
    if(typeof step!=="number" || typeof comparison!=="number" || active===undefined ||
       skipped===undefined || active===skipped || !reach(active,guard.id))continue;
    const first=cfg.blocks[active]!.instructions[0];
    if(!first || (first.opcode!==Opcode.GETGLOBAL && first.opcode!==Opcode.GETIMPORT) ||
       first.a!==one.a)continue;
    for(const entry of cfg.blocks){
      if(entry.unreachable || entry.id===guard.id || entry.successors.length!==1 ||
         hop(entry.successors[0])!==active || reach(guard.id,entry.id))continue;
      let at=entry.instructions.length;
      while(at>0 && (entry.instructions[at-1]!.opcode===Opcode.JUMP || entry.instructions[at-1]!.opcode===Opcode.NOP))at--;
      const load=entry.instructions[at-2], add=entry.instructions[at-1];
      if(load?.rawWord!==one.rawWord || add?.rawWord!==inc.rawWord ||
         entry.instructions.slice(at-2).some(i=>pinned.has(i.pc)))continue;
      const prior=entry.instructions.slice(0,at-2);
      let initial=prior.length-1;
      while(initial>=0 && !prior[initial]!.defs.includes(inc.a))initial--;
      const init=prior[initial];
      if(!init || (init.opcode!==Opcode.LOADK && init.opcode!==Opcode.LOADN) ||
         prior.slice(initial+1).some(i=>i.call || i.opcode===Opcode.GETVARARGS))continue;
      const start=resultOf(init,new Map(),proto);
      if(typeof start!=="number" || start+step===comparison)continue;
      const offset=guard.startPc-load.pc-1;
      if(offset< -32768 || offset>32767)continue;
      code??=proto.code.slice();
      code.fill(0,load.pc,entry.endPc);
      code[load.pc]=encodeAd(Opcode.JUMP,0,offset);
    }
  }
  if(!code)return proto;
  const instructions=decodeCodeStream(code,proto.constants.length);
  const old=new Map(proto.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
  for(const i of instructions)i.originalPc=old.get(i.pc);
  return {...proto,code,instructions};
}

/** Some layouts use a later REF slot to carry the same numeric operand
 * into every trip, before overwriting it for this trip's new cell. Use the
 * ordinary register/constant opcode at that first update so the incoming
 * scratch operand cannot be mistaken for the identity of the REF cell. */
function recoverCapturedLoopScratch(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length || !proto.instructions.some(i => i.capture?.type === CaptureType.REF))
    return proto;
  const cfg = buildControlFlowGraph(proto);
  const dom = computeDominators(cfg);
  const pinned = new Set<number>();
  for (const i of proto.instructions) if (i.jumpTarget !== undefined &&
      (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT))
    for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
  let code: Uint32Array | undefined;
  for (const body of cfg.blocks) {
    const op = body.instructions[0];
    if (body.unreachable || !op || (op.opcode !== Opcode.ADD && op.opcode !== Opcode.SUB) ||
        op.a !== op.b || op.b === op.c || pinned.has(op.pc) || body.predecessors.length < 2) continue;
    const slot = op.c;
    const capture = body.instructions.findIndex(i => i.capture?.type === CaptureType.REF && i.capture.source === slot);
    if (capture <= 1 || !body.instructions.slice(1,capture).some(i => i.a === slot &&
        (i.opcode === Opcode.MUL || i.opcode === Opcode.MULK || i.opcode === Opcode.MOVE))) continue;
    const preds = body.predecessors.filter(id => !cfg.blocks[id]!.unreachable);
    if (!preds.some(id => dom.dominates(body.id,id)) || !preds.some(id => !dom.dominates(body.id,id))) continue;
    const choices = preds.map(id => {
      const block = cfg.blocks[id]!;
      let n = block.instructions.length - 1;
      while (n >= 0 && (block.instructions[n]!.opcode === Opcode.NOP ||
          block.instructions[n]!.opcode === Opcode.JUMP)) n--;
      const i = block.instructions[n];
      if (i?.opcode !== Opcode.LOADK || pinned.has(i.pc) || i.a !== slot || i.d < 0 || i.d > 255 ||
          proto.constants[i.d]?.kind !== "number") return undefined;
      if (dom.dominates(body.id,id)) {
        const close = block.instructions[n-1];
        if (close?.opcode !== Opcode.CLOSEUPVALS || close.a > slot) return undefined;
      }
      return i.d;
    });
    const choice = choices[0];
    if (choice === undefined || choices.some(i => i !== choice)) continue;
    code ??= proto.code.slice();
    code[op.pc] = encodeAbc(op.opcode === Opcode.ADD ? Opcode.ADDK : Opcode.SUBK, op.a, op.b, choice);
  }
  // At a different optimization level, both lanes may already compute
  // the captured value in separate prefixes. Move neither calculation:
  // join the exact packets after the backedge's CLOSE and before capture.
  for (const body of cfg.blocks) {
    const captured = body.instructions.find(i => i.capture?.type === CaptureType.REF);
    const slot = captured?.capture?.source;
    const preds = body.predecessors.filter(id => !cfg.blocks[id]!.unreachable);
    if (body.unreachable || slot === undefined || preds.length !== 2 ||
        body.instructions.slice(0,body.instructions.indexOf(captured!)).some(i => i.defs.includes(slot))) continue;
    const preId = preds.find(id => !dom.dominates(body.id,id));
    const backId = preds.find(id => dom.dominates(body.id,id));
    if (preId === undefined || backId === undefined) continue;
    const entry = cfg.blocks[preId]!, back = cfg.blocks[backId]!;
    if (entry.successors.length !== 1 || back.successors.length !== 1 ||
        proto.instructions.some(i => i.capture?.type === CaptureType.REF && i.capture.source === slot &&
          !dom.dominates(body.id,cfg.blockOfPc.get(i.pc)!))) continue;
    const packet = (b: typeof entry) => {
      let n=b.instructions.length;
      while(n>0 && (b.instructions[n-1]!.opcode === Opcode.JUMP || b.instructions[n-1]!.opcode === Opcode.NOP)) n--;
      const multiply=b.instructions[n-1], update=b.instructions[n-2];
      if (multiply?.opcode !== Opcode.MULK || multiply.a !== slot || !update ||
          (update.opcode !== Opcode.ADDK && update.opcode !== Opcode.SUBK) ||
          update.a !== update.b || update.a === slot || multiply.b !== update.a ||
          b.instructions.slice(n-2).some(i => pinned.has(i.pc))) return undefined;
      return {update, multiply, n};
    };
    const first = packet(entry), repeated = packet(back);
    if (!first || !repeated || first.update.rawWord !== repeated.update.rawWord ||
        first.multiply.rawWord !== repeated.multiply.rawWord ||
        !back.instructions.slice(0,repeated.n-2).some(i => i.opcode === Opcode.CLOSEUPVALS && i.a <= slot)) continue;
    const off = first.update.pc - repeated.update.pc - 1;
    if (off < -32768 || off > 32767) continue;
    code ??= proto.code.slice();
    code.fill(0, repeated.update.pc, back.endPc);
    code[repeated.update.pc] = encodeAd(Opcode.JUMP,0,off);
  }
  if (!code) return proto;
  const instructions = decodeCodeStream(code, proto.constants.length);
  for (const [i, op] of instructions.entries()) op.originalPc = proto.instructions[i]!.originalPc ?? op.pc;
  return {...proto, code, instructions};
}

/** An optimized FORNPREP can retain the one possible trip after the
 * matching FORNLOOP is gone. Literal numeric operands never coerce and do
 * not change the register slots, so its comparison may become a plain edge. */
function foldStepLessLiteralPrep(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length) return proto;
  const stepped = new Set(proto.instructions.filter(i => i.opcode === Opcode.FORNLOOP).map(i => i.a));
  if (!proto.instructions.some(i => i.opcode === Opcode.FORNPREP)) return proto;
  const cfg = buildControlFlowGraph(proto);
  const pinned = new Set<number>();
  for (const i of proto.instructions) if (i.jumpTarget !== undefined &&
      (isFastCall(i.opcode) || i.opcode === Opcode.FINCONSTRUCT))
    for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
  let code: Uint32Array | undefined;
  for (const b of cfg.blocks) {
    const prep = b.instructions.at(-1);
    if (b.unreachable || prep?.opcode !== Opcode.FORNPREP ||
        prep.jumpTarget === undefined || pinned.has(prep.pc) || b.instructions.length < 4) continue;
    if (stepped.has(prep.a)) {
      // Another loop can reuse the control window. When this prep's whole
      // taken arm is an immediate terminal block its step cannot execute.
      // Leave other loops, conditional bodies and dynamic coercions alone.
      const body = b.fallthrough === undefined ? undefined : cfg.blocks[b.fallthrough];
      if (!body || body.unreachable || body.successors.length !== 0 ||
          body.instructions.at(-1)?.opcode !== Opcode.RETURN) continue;
    }
    const inputs = b.instructions.slice(-4, -1);
    if (inputs.some(i => pinned.has(i.pc) || (i.opcode !== Opcode.LOADN && i.opcode !== Opcode.LOADK))) continue;
    const values = new Map(inputs.map(i => [i.a,resultOf(i,new Map(),proto)]));
    const [limit, step, index] = [values.get(prep.a), values.get(prep.a+1), values.get(prep.a+2)];
    if (typeof limit !== "number" || typeof step !== "number" || typeof index !== "number") continue;
    const enters = step > 0 ? index <= limit : limit <= index;
    code ??= proto.code.slice();
    code[prep.pc] = enters ? encodeAbc(Opcode.NOP,0,0,0) : encodeAd(Opcode.JUMP,0,prep.jumpTarget-prep.pc-1);
  }
  if (!code) return proto;
  const instructions = decodeCodeStream(code,proto.constants.length);
  for (const [i, insn] of instructions.entries()) insn.originalPc = proto.instructions[i]!.originalPc ?? insn.pc;
  return {...proto, code, instructions};
}

/** The skip and one-trip paths of a numeric prep may each contain a
 * copy of the exit prefix. Share that prefix only with identical bytecode
 * and the same outgoing physical edge; never move effects before the prep. */
function shareStepLessPrepExit(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length || !proto.instructions.some(i => i.opcode === Opcode.FORNPREP)) return proto;
  const cfg = buildControlFlowGraph(proto);
  const dom = computeDominators(cfg), post = computePostDominators(cfg);
  const pinned = new Set<number>();
  for (const i of proto.instructions) {
    if (i.jumpTarget === undefined || !(isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)) continue;
    for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
  }
  const packet = (block: (typeof cfg.blocks)[number]) => {
    if (block.unreachable || block.successors.length !== 1) return undefined;
    const instructions = block.instructions.filter(i => i.opcode !== Opcode.NOP && i.opcode !== Opcode.JUMP);
    if (instructions.length < 3 || instructions.length > 12 ||
        block.instructions.some(i => pinned.has(i.pc)) ||
        !instructions.some(i => i.opcode === Opcode.CALL) ||
        !instructions.every(i => i.opcode === Opcode.GETGLOBAL || i.opcode === Opcode.GETIMPORT ||
          i.opcode === Opcode.LOADN || i.opcode === Opcode.LOADK || i.opcode === Opcode.MOVE ||
          (i.opcode === Opcode.CALL && i.b > 0 && i.c > 0))) return undefined;
    return instructions.map(i => `${i.rawWord}:${i.aux ?? ""}`).join("/");
  };
  let code: Uint32Array | undefined;
  for (const prep of cfg.blocks) {
    if (prep.unreachable || prep.instructions.at(-1)?.opcode !== Opcode.FORNPREP ||
        prep.fallthrough === undefined || prep.branch === undefined ||
        prep.branch === prep.fallthrough) continue;
    const exit = cfg.blocks[prep.branch]!, first = cfg.blocks[prep.fallthrough]!;
    const join = post.ipdom[prep.id];
    if (join === undefined || join < 0 || exit.successors[0] !== join || exit.predecessors.some(id => id !== prep.id && !cfg.blocks[id]!.unreachable)) continue;
    const key = packet(exit);
    if (!key) continue;
    const picked = cfg.blocks[join]!.predecessors.filter(id => id !== exit.id &&
      dom.dominates(first.id,id) && post.postDominates(id,first.id) && packet(cfg.blocks[id]!) === key);
    if (picked.length !== 1) continue;
    const other = cfg.blocks[picked[0]!]!;
    if (other.id === first.id || other.id === prep.id || other.startPc === 0 ||
        code?.[other.startPc] !== undefined && code[other.startPc] !== proto.code[other.startPc]) continue;
    const offset = exit.startPc - other.startPc - 1;
    if (offset < -32768 || offset > 32767) continue;
    code ??= proto.code.slice();
    code.fill(encodeAbc(Opcode.NOP,0,0,0),other.startPc,other.endPc);
    code[other.startPc] = encodeAd(Opcode.JUMP,0,offset);
  }
  if (!code) return proto;
  const instructions = decodeCodeStream(code, proto.constants.length);
  const old = new Map(proto.instructions.map(i=>[i.pc,i]));
  for (const i of instructions) i.originalPc = old.get(i.pc)?.originalPc ?? i.pc;
  return {...proto,code,instructions};
}

/** A rotated repeat can have one initial edge to its latch and another
 * directly to its body. Redirect only a known first comparison when the
 * bound is private and its slot is definitely replaced at the same body. */
function threadLiteralLatchEntry(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length || proto.instructions.length < 10) return proto;
  const insns = proto.instructions;
  const index = new Map(insns.map((i, at) => [i.pc, at]));
  const captured = new Set(insns.flatMap(i => i.capture?.type === CaptureType.REF ? [i.capture.source] : []));
  const pinned = new Set<number>();
  for (const i of insns) {
    if (i.jumpTarget === undefined || !(isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)) continue;
    for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
  }
  const ordinary = (pc: number | undefined): number | undefined => {
    for (let n = 0; n < 5 && pc !== undefined && !pinned.has(pc); n++) {
      const at = index.get(pc);
      if (at === undefined) break;
      const i = insns[at]!;
      if (i.opcode === Opcode.JUMP) pc = i.jumpTarget;
      else if (i.opcode === Opcode.NOP) pc = insns[at + 1]?.pc;
      else if (i.opcode === Opcode.JUMPBACK || i.opcode === Opcode.JUMPX) return undefined;
      else return pc;
    }
    return undefined;
  };
  const lastPollTo = new Map<number, number>();
  for (const i of insns) if (i.opcode === Opcode.JUMPBACK && i.jumpTarget !== undefined && i.pc < i.jumpTarget) {
    lastPollTo.set(i.jumpTarget, i.pc);
  }
  const matches = [];
  for (const from of insns) {
    if ((from.opcode !== Opcode.JUMP && from.opcode !== Opcode.JUMPIF && from.opcode !== Opcode.JUMPIFNOT) ||
        from.jumpTarget === undefined || pinned.has(from.pc)) continue;
    const at = index.get(from.jumpTarget);
    if (at === undefined) continue;
    const bound = insns[at]!, test = insns[at + 1];
    if ((bound.opcode !== Opcode.LOADN && bound.opcode !== Opcode.LOADK) ||
        typeof resultOf(bound, new Map(), proto) !== "number" || !test ||
        (test.opcode !== Opcode.JUMPIFNOTLT && test.opcode !== Opcode.JUMPIFLT) ||
        test.aux !== bound.a || test.a === bound.a || captured.has(bound.a) || captured.has(test.a) ||
        pinned.has(bound.pc) || pinned.has(test.pc)) continue;
    const fall = ordinary(insns[at + 2]?.pc), taken = ordinary(test.jumpTarget);
    if (fall === undefined || taken === undefined || fall === taken) continue;
    const head = fall < bound.pc ? fall : taken < bound.pc ? taken : undefined;
    if (head === undefined || (fall < bound.pc && taken < bound.pc)) continue;
    const headAt = index.get(head)!, update = insns[headAt]!, overwrite = insns[headAt + 1];
    if ((update.opcode !== Opcode.ADDK && update.opcode !== Opcode.SUBK) ||
        update.a !== test.a || update.b !== test.a || proto.constants[update.c]?.kind !== "number" ||
        !overwrite || overwrite.a !== bound.a || overwrite.uses.includes(bound.a) ||
        ![Opcode.GETGLOBAL, Opcode.LOADK, Opcode.LOADN, Opcode.LOADNIL].includes(overwrite.opcode)) continue;
    if ((lastPollTo.get(bound.pc) ?? -1) <= head) continue;
    matches.push({from, bound, test, head, fall, taken});
  }
  if (!matches.length) return proto;
  const facts = constantsAt(proto);
  let code: Uint32Array | undefined;
  for (const {from, bound, test, head, fall, taken} of matches) {
    const entry = facts.get(from.pc);
    if (typeof entry?.get(test.a) !== "number" || facts.get(test.pc)?.has(test.a)) continue;
    const state = new Map(entry);
    transfer(bound, state, proto, captured);
    const condition = branchOf(test, state, proto);
    if (condition === undefined || (condition ? taken : fall) !== head) continue;
    const offset = head - from.pc - 1;
    if (offset < -32768 || offset > 32767) continue;
    code ??= proto.code.slice();
    code[from.pc] = encodeAd(from.opcode, from.a, offset);
  }
  if (!code) return proto;
  const instructions = decodeCodeStream(code, proto.constants.length);
  for (const [i, decoded] of instructions.entries()) decoded.originalPc = insns[i]!.originalPc ?? insns[i]!.pc;
  return {...proto, code, instructions};
}

/** A shuffled loop can bypass its body on an early path by jumping into
 * its latch test. Specialize only explicit incoming edges on which the
 * tested private register is already known. Preserve the jump's opcode,
 * execution order, fallthrough, polling and stack protocol. */
function threadKnownTruthEntries(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length || proto.instructions.length < 8) return proto;
  const insns = proto.instructions;
  const index = new Map(insns.map((insn, at) => [insn.pc, at]));
  const captured = new Set(insns.flatMap(i => i.capture?.type === CaptureType.REF ? [i.capture.source] : []));
  const touched = new Set<number>();
  for (const i of insns) {
    if (i.jumpTarget === undefined || !(isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)) continue;
    for (let pc = i.pc; pc <= i.jumpTarget; pc++) touched.add(pc);
  }
  const ordinaryTarget = (pc: number | undefined): number | undefined => {
    for (let i = 0; pc !== undefined && i < 5; i++) {
      const at = index.get(pc);
      if (at === undefined || touched.has(pc)) return undefined;
      const op = insns[at]!;
      if (op.opcode === Opcode.JUMP) { pc = op.jumpTarget; continue; }
      if (op.opcode === Opcode.NOP) { pc = insns[at + 1]?.pc; continue; }
      if (op.opcode === Opcode.JUMPX || op.opcode === Opcode.JUMPBACK) return undefined;
      return pc;
    }
    return undefined;
  };
  const destinations = (test: DecodedInstruction) => ({
    fall: ordinaryTarget(insns[index.get(test.pc)! + 1]?.pc),
    taken: ordinaryTarget(test.jumpTarget),
  });
  const entries = new Map<number, DecodedInstruction[]>();
  for (const insn of insns) {
    if (insn.jumpTarget === undefined) continue;
    const test = insns[index.get(insn.jumpTarget) ?? -1];
    if (!test || (test.opcode !== Opcode.JUMPIF && test.opcode !== Opcode.JUMPIFNOT) ||
        test.jumpTarget === undefined || captured.has(test.a) ||
        touched.has(insn.pc) || touched.has(test.pc)) continue;
    const {fall, taken} = destinations(test);
    if (fall === undefined || taken === undefined || (fall >= test.pc && taken >= test.pc)) continue;
    if (insn.opcode !== Opcode.JUMP && insn.opcode !== Opcode.JUMPX &&
        insn.opcode !== Opcode.JUMPIF && insn.opcode !== Opcode.JUMPIFNOT) continue;
    const group = entries.get(test.pc);
    if (group) group.push(insn); else entries.set(test.pc, [insn]);
  }
  if (![...entries.values()].some(xs => xs.length >= 2)) return proto;
  const facts = constantsAt(proto);
  const code = proto.code.slice();
  let changed = false;
  for (const [pc, sources] of entries) {
    const test = insns[index.get(pc)!]!;
    if (sources.length < 2 || facts.get(pc)?.has(test.a)) continue;
    for (const from of sources) {
      const before = facts.get(from.pc);
      if (!before?.has(test.a)) continue;
      // These source opcodes never define a register. Preserve the
      // originally taken source edge and change only its destination.
      const {fall, taken} = destinations(test);
      const target = branchOf(test, before, proto) ? taken : fall;
      if (target === undefined || target === from.pc || target === pc || target === 0) continue;
      const offset = target - from.pc - 1;
      const wide = from.opcode === Opcode.JUMPX;
      if (wide ? offset < -8388608 || offset > 8388607 : offset < -32768 || offset > 32767) continue;
      code[from.pc] = wide ? encodeE(from.opcode, offset) : encodeAd(from.opcode, from.a, offset);
      changed = true;
    }
  }
  // The previous conditional can reach a latch by physical fallthrough.
  // If that edge is proved, keep its address as a bridge and move the
  // original test to a new block for the unknown incoming jumps. Do not
  // append if the original end could be entered or normal execution could
  // fall into it. The pass never changes the opcode on incoming jumps.
  if (insns.at(-1)?.opcode === Opcode.RETURN && !insns.some(i => i.jumpTarget === proto.code.length)) {
    for (const [pc] of entries) {
      const at = index.get(pc)!, test = insns[at]!, prior = insns[at - 1];
      if (!prior || (prior.opcode !== Opcode.JUMPIF && prior.opcode !== Opcode.JUMPIFNOT) ||
          prior.jumpTarget === pc || touched.has(prior.pc) || facts.get(pc)?.has(test.a)) continue;
      const before = facts.get(prior.pc);
      if (!before?.has(test.a)) continue;
      const {fall, taken} = destinations(test);
      if (fall === undefined || taken === undefined || fall === pc || taken === pc ||
          fall === prior.pc || taken === prior.pc || fall >= pc && taken >= pc) continue;
      const proved = branchOf(test, before, proto) ? taken : fall;
      if (proved >= pc) continue;
      const offsetInRange = (x: number) => x >= -32768 && x <= 32767;
      const end = code.length, offsets = [proved - pc - 1, taken - end - 1, fall - end - 2];
      if (offsets.some(x => !offsetInRange(x))) continue;
      const jumps = insns.filter(i => i.jumpTarget === pc && code[i.pc] === proto.code[i.pc]);
      if (jumps.length === 0 || jumps.some(i => touched.has(i.pc) || (i.opcode !== Opcode.JUMP &&
          i.opcode !== Opcode.JUMPX && i.opcode !== Opcode.JUMPBACK &&
          i.opcode !== Opcode.JUMPIF && i.opcode !== Opcode.JUMPIFNOT) ||
          (i.opcode !== Opcode.JUMPX && !offsetInRange(end - i.pc - 1)))) continue;
      const appended = new Uint32Array(end + 2);
      appended.set(code);
      appended[pc] = encodeAd(Opcode.JUMP, 0, offsets[0]!);
      appended[end] = encodeAd(test.opcode, test.a, offsets[1]!);
      appended[end + 1] = encodeAd(Opcode.JUMP, 0, offsets[2]!);
      for (const i of jumps) {
        const offset = end - i.pc - 1;
        appended[i.pc] = i.opcode === Opcode.JUMPX ? encodeE(i.opcode, offset) : encodeAd(i.opcode, i.a, offset);
      }
      const lineInfo: LineInfo | undefined = proto.lineInfo ? {
        lineGapLog2: 0, deltas: new Uint8Array(appended.length),
        absolute: Int32Array.from({length: appended.length}, (_, i) => {
          const line = lineAt(proto, i < end ? i : pc) ?? proto.lineDefined;
          const prior = i === 0 ? 0 : lineAt(proto, i - 1 < end ? i - 1 : pc) ?? proto.lineDefined;
          return line - prior;
        }),
      } : undefined;
      const instructions = decodeCodeStream(appended, proto.constants.length);
      for (const [i, insn] of instructions.entries()) insn.originalPc = insns[i]?.originalPc ?? insns[i]?.pc ?? test.originalPc ?? pc;
      return {...proto, code: appended, instructions, lineInfo};
    }
  }
  if (!changed) return proto;
  const instructions = decodeCodeStream(code, proto.constants.length);
  for (const [i, insn] of instructions.entries()) insn.originalPc = insns[i]!.originalPc ?? insns[i]!.pc;
  return {...proto, code, instructions};
}

/** FORNPREP and FORNLOOP may enter copies of the same opening guard or
 * FASTCALL1 packet. For comparisons, prove identical ordered continuations.
 * For fast calls, compare the selector, complete fallback CALL packet, and
 * common body tail to the exact step. Both fast-success and fallback modes
 * are retained; neither mode is replaced with a presumed builtin. */
export function linkNumericStepEntries(proto: Prototype, prototypes: readonly Prototype[]): Prototype {
  if (proto.locals.length || proto.feedback.length) return proto;
  const insns = proto.instructions, index = new Map(insns.map((insn, at) => [insn.pc, at]));
  const targets = new Set(insns.flatMap(insn => insn.jumpTarget === undefined ? [] : [insn.jumpTarget]));
  const skip = (at: number | undefined): number | undefined => {
    for (let k = 0; at !== undefined && k < 8; k++) {
      const insn = insns[at];
      if (!insn) return undefined;
      if (insn.opcode === Opcode.JUMP) { at = index.get(insn.jumpTarget!); continue; }
      if (insn.opcode === Opcode.NOP) { at++; continue; }
      if (insn.opcode === Opcode.JUMPBACK || insn.opcode === Opcode.JUMPX) return undefined;
      return at;
    }
    return undefined;
  };
  const packet = (at: number | undefined): {entry: number; key: string; tail: number} | undefined => {
    if (at === undefined) return undefined;
    const fast = insns[at];
    if (fast?.opcode !== Opcode.FASTCALL1 || fast.jumpTarget === undefined || fast.c > 6) return undefined;
    const landing = index.get(fast.jumpTarget);
    if (landing === undefined || landing <= at + 1) return undefined;
    const call = insns[landing - 1]!;
    if (call.opcode !== Opcode.CALL || call.b !== 2 || call.c !== 2) return undefined;
    const fallback = insns.slice(at + 1, landing - 1);
    if (fallback.some(insn => targets.has(insn.pc) || insn.opcode !== Opcode.MOVE) || targets.has(call.pc)) return undefined;
    const tail = skip(landing);
    if (tail === undefined) return undefined;
    return {entry: fast.pc, key: [fast.rawWord, ...fallback.map(i => i.rawWord), call.rawWord].join(":"), tail};
  };
  // An exact fresh closure packet may capture the actual iteration
  // value. Unlike DUPCLOSURE, NEWCLOSURE never uses a prototype cache:
  // changing only the entry preserves the count and identity of allocations.
  const valueClosure = (at: number, step: DecodedInstruction):
    {key: string; tail: number} | undefined => {
    const creation = insns[at], cap = insns[at + 1];
    if (creation?.opcode !== Opcode.NEWCLOSURE || cap?.opcode !== Opcode.CAPTURE ||
        targets.has(cap.pc) || cap.capture?.type !== CaptureType.VAL ||
        cap.capture.source !== step.a + 2 || creation.a <= step.a + 2 ||
        prototypes[proto.childProtoIds[creation.d] ?? -1]?.numUpvalues !== 1) return undefined;
    const tail = skip(at + 2);
    if (tail === undefined) return undefined;
    const store = insns[tail]!;
    if (store.opcode !== Opcode.SETTABLE || store.a !== creation.a || store.c !== cap.capture.source ||
        insns[skip(tail + 1) ?? -1] !== step) return undefined;
    return {key: [creation.rawWord, cap.rawWord].join(":"), tail};
  };
  // A peeled fresh closure can feed the same second fresh closure
  // before the iterator step. Both allocations and both by-value captures
  // still occur once per iteration; neither identity is folded or cached.
  const chainedValueClosure = (at: number, step: DecodedInstruction):
    {key: string; tail: number} | undefined => {
    const creation = insns[at], cap = insns[at + 1];
    if (creation?.opcode !== Opcode.NEWCLOSURE || cap?.opcode !== Opcode.CAPTURE ||
        targets.has(cap.pc) || cap.capture?.type !== CaptureType.VAL ||
        creation.a <= step.a + 2 ||
        prototypes[proto.childProtoIds[creation.d] ?? -1]?.numUpvalues !== 1) return undefined;
    const tail = skip(at + 2);
    if (tail === undefined) return undefined;
    const second = insns[tail], value = insns[tail + 1];
    if (second?.opcode !== Opcode.NEWCLOSURE || value?.opcode !== Opcode.CAPTURE ||
        targets.has(value.pc) || value.capture?.type !== CaptureType.VAL ||
        value.capture.source !== creation.a || second.a <= step.a + 2 ||
        prototypes[proto.childProtoIds[second.d] ?? -1]?.numUpvalues !== 1 ||
        insns[skip(tail + 2) ?? -1] !== step) return undefined;
    return {key: [creation.rawWord, cap.rawWord].join(":"), tail};
  };
  // Matching a complete packet keeps VM effects in their original order.
  // A fast call includes its entire ordinary fallback and both paths must
  // land at the same end. A fresh closure includes each ordered capture;
  // cached DUPCLOSURE is deliberately excluded.
  const openingPacket = (at: number, step: DecodedInstruction):
    {end: number; identity: string; significant: boolean} | undefined => {
    const i = insns[at];
    if (!i) return undefined;
    let end = at + 1, significant = false;
    if (i.opcode === Opcode.NEWCLOSURE) {
      if (i.a <= step.a + 2) return undefined;
      const count = prototypes[proto.childProtoIds[i.d] ?? -1]?.numUpvalues;
      if (count === undefined || count > 16 || insns.slice(end, end + count).length !== count ||
          insns.slice(end, end + count).some(x => x.opcode !== Opcode.CAPTURE || !x.capture || targets.has(x.pc))) return undefined;
      end += count;
      significant = true;
    } else if (i.opcode === Opcode.FASTCALL1 || i.opcode === Opcode.FASTCALL2 || i.opcode === Opcode.FASTCALL2K) {
      const landing = i.jumpTarget === undefined ? undefined : index.get(i.jumpTarget);
      if (landing === undefined || landing <= at + 2 || landing > at + 7) return undefined;
      const call = insns[landing - 1]!;
      if (call.opcode !== Opcode.CALL || call.c === 0 || targets.has(call.pc)) return undefined;
      const fallback = insns.slice(at + 1, landing - 1);
      if (fallback.some(x => targets.has(x.pc) || (x.opcode !== Opcode.MOVE && x.opcode !== Opcode.LOADK &&
          x.opcode !== Opcode.GETIMPORT && (x.opcode !== Opcode.GETVARARGS || !proto.isVararg ||
            x.b !== 0 || call.b !== 0 || x !== fallback.at(-1) || x.a <= call.a)))) return undefined;
      if (call.b === 0 && fallback.at(-1)?.opcode !== Opcode.GETVARARGS) return undefined;
      end = landing;
      significant = true;
    } else if (i.opcode === Opcode.NAMECALL) {
      // NAMECALL installs the receiver and method together, and may use
      // metamethod dispatch. Keep its exact adjacent CALL as one packet.
      const call = insns[end];
      if (call?.opcode !== Opcode.CALL || call.a !== i.a || call.b < 2 ||
          call.c === 0 || targets.has(call.pc)) return undefined;
      end++;
      significant = true;
    } else if (i.opcode === Opcode.NEWTABLE) {
      // A fresh allocation remains a fresh allocation on every entry.
      // Compare the target register and complete size hint (including AUX).
      significant = true;
    } else if (i.opcode === Opcode.CALL) {
      // Without a proved producer the open end of a call does not fit this
      // bounded packet. Fixed frames keep every callee and effect in order.
      if (i.b === 0 || i.c === 0) return undefined;
      significant = true;
    } else if (i.opcode === Opcode.GETGLOBAL || i.opcode === Opcode.GETIMPORT ||
        i.opcode === Opcode.GETTABLEKS || i.opcode === Opcode.GETTABLE || i.opcode === Opcode.GETUPVAL) {
      significant = true; // may consult the environment or a metamethod
    } else if (i.opcode !== Opcode.MOVE && i.opcode !== Opcode.LOADN && i.opcode !== Opcode.LOADK &&
        i.opcode !== Opcode.LOADKX && i.opcode !== Opcode.LOADNIL && i.opcode !== Opcode.ADD &&
        i.opcode !== Opcode.MULK && i.opcode !== Opcode.MUL && i.opcode !== Opcode.MINUS &&
        i.opcode !== Opcode.SUB && i.opcode !== Opcode.SUBK &&
        i.opcode !== Opcode.CONCAT &&
        i.opcode !== Opcode.SETTABLE && i.opcode !== Opcode.SETTABLEKS && i.opcode !== Opcode.CLOSEUPVALS &&
        (i.opcode !== Opcode.LOADB || i.c !== 0)) return undefined;
    return {end, identity: insns.slice(at,end).flatMap(x=>[x.rawWord,x.aux]).join(":"), significant};
  };
  let openingPost: ReturnType<typeof computePostDominators> | undefined;
  const sameOpeningGuard = (left: number, right: number, step: DecodedInstruction): boolean => {
    const x=insns[left]!,y=insns[right]!;
    if ((x.opcode!==Opcode.JUMPIF && x.opcode!==Opcode.JUMPIFNOT &&
         x.opcode!==Opcode.JUMPIFEQ && x.opcode!==Opcode.JUMPIFNOTEQ &&
         x.opcode!==Opcode.JUMPXEQKN) ||
        x.opcode!==y.opcode || x.a!==y.a || x.aux!==y.aux) return false;
    const xYes=skip(index.get(x.jumpTarget!)),yYes=skip(index.get(y.jumpTarget!));
    const xNo=skip(left+1),yNo=skip(right+1);
    if(xYes===undefined||xNo===undefined||xYes===xNo||xYes!==yYes||xNo!==yNo) return false;
    const cfg=guardCfg??=buildControlFlowGraph(proto), post=openingPost??=computePostDominators(cfg);
    const home=cfg.blockOfPc.get(y.pc);
    if(home===undefined) return false;
    const join=post.ipdom[home];
    const firstOp=join===undefined||join<0?undefined:cfg.blocks[join]?.instructions[0];
    return firstOp!==undefined && leadsToStep(firstOp,step);
  };
  const sharesPeeledOpening = (first: number, repeated: number, step: DecodedInstruction, requireGuard = false): boolean => {
    let f=first, r=repeated, significant=false;
    for (let n=0;n<=12;n++) {
      const left=skip(f), right=skip(r);
      if (left === undefined || right === undefined) return false;
      if (left === right) {
        const common = insns[left]!;
        // A shared per-iteration close must not also end cells from an
        // enclosing scope. Leave those entry lanes in their original form.
        if (common.opcode === Opcode.CLOSEUPVALS && common.a <= step.a + 2) return false;
        return !requireGuard && significant && left !== first && left !== repeated && leadsToStep(common,step);
      }
      if (significant && sameOpeningGuard(left,right,step)) return true;
      // Explicit transfers to the start of a packet are fine. Entry
      // through its middle is excluded by the individual packet proofs.
      const a=openingPacket(left,step), b=openingPacket(right,step);
      if (!a || !b || a.identity !== b.identity) return false;
      f=a.end;
      r=b.end;
      significant ||= a.significant;
    }
    return false;
  };
  // A repeated fresh REF closure can update its enclosing scalar before
  // reaching the same physical guard. Keep the allocation and the update
  // in order; the guard's successors (including exits) are never rewritten.
  let guardCfg: ReturnType<typeof buildControlFlowGraph> | undefined;
  let guardDom: ReturnType<typeof computeDominators> | undefined;
  const leadsToStep = (start: DecodedInstruction, step: DecodedInstruction): boolean => {
    const cfg = guardCfg ??= buildControlFlowGraph(proto);
    const dom = guardDom ??= computeDominators(cfg);
    const head = cfg.blockOfPc.get(start.pc), latch = cfg.blockOfPc.get(step.pc);
    return head !== undefined && latch !== undefined && !cfg.blocks[head]!.unreachable &&
      !cfg.blocks[latch]!.unreachable && dom.dominates(head, latch);
  };
  const refClosureGuard = (at: number, step: DecodedInstruction):
    {key: string; tail: number} | undefined => {
    const [create, cap, update, value] = insns.slice(at, at + 4);
    if (create?.opcode !== Opcode.NEWCLOSURE || cap?.opcode !== Opcode.CAPTURE ||
        cap.capture?.type !== CaptureType.REF || create.a <= step.a + 2 ||
        cap.capture.source >= step.a || update?.opcode !== Opcode.SUBK ||
        update.a !== cap.capture.source || update.b !== update.a || value?.opcode !== Opcode.LOADK ||
        value.a <= step.a + 2 || value.a === create.a ||
        prototypes[proto.childProtoIds[create.d] ?? -1]?.numUpvalues !== 1 ||
        insns.slice(at + 1, at + 4).some(i => targets.has(i.pc))) return undefined;
    const tail = skip(at + 4);
    if (tail === undefined) return undefined;
    const condition = insns[tail];
    if (condition?.opcode !== Opcode.JUMPIFLT || condition.a !== value.a ||
        condition.aux !== cap.capture.source || condition.jumpTarget === undefined) return undefined;
    if (!leadsToStep(condition, step)) return undefined;
    return {key:[create.rawWord,cap.rawWord,update.rawWord,value.rawWord].join(":"), tail};
  };
  // Some peeled bodies create a fresh iteration cell and also borrow an
  // enclosing open cell. Both copies must have the same ordered effects
  // up to the one close that ends only the iteration cell at the step.
  const refClosureStore = (at: number, step: DecodedInstruction):
    {key: string; tail: number} | undefined => {
    const [factor, init, create, outer, inner, store, delta, update] = insns.slice(at, at + 8);
    if (factor?.opcode !== Opcode.LOADK || init?.opcode !== Opcode.MUL || init.c !== factor.a ||
        create?.opcode !== Opcode.NEWCLOSURE || outer?.opcode !== Opcode.CAPTURE ||
        inner?.opcode !== Opcode.CAPTURE || outer.capture?.type !== CaptureType.REF ||
        inner.capture?.type !== CaptureType.REF || inner.capture.source !== init.a ||
        outer.capture.source >= step.a || init.a <= step.a + 2 || init.b !== step.a + 2 ||
        store?.opcode !== Opcode.SETTABLE || store.a !== create.a || store.c !== step.a + 2 ||
        delta?.opcode !== Opcode.LOADK || update?.opcode !== Opcode.SUB ||
        update.a !== outer.capture.source || update.b !== update.a || update.c !== delta.a ||
        prototypes[proto.childProtoIds[create.d] ?? -1]?.numUpvalues !== 2 ||
        insns.slice(at + 1, at + 8).some(i => targets.has(i.pc))) return undefined;
    const tail = skip(at + 8);
    if (tail === undefined) return undefined;
    const close = insns[tail];
    if (close?.opcode !== Opcode.CLOSEUPVALS || close.a !== inner.capture.source ||
        insns[skip(tail + 1) ?? -1] !== step) return undefined;
    return {key: insns.slice(at, at + 8).map(i => i.rawWord).join(":"), tail};
  };
  // The copied global and field lookups may invoke environment or table
  // metamethods, so compare the whole ordered prefix. Keep both lookups
  // once per iteration and the fixed call in the actual shared tail.
  const calleeLookup = (at: number, step: DecodedInstruction):
    {key: string; tail: number} | undefined => {
    const global = insns[at], field = insns[at + 1];
    if (global?.opcode !== Opcode.GETGLOBAL || field?.opcode !== Opcode.GETTABLEKS ||
        global.a !== field.b || global.a !== field.a || global.a <= step.a + 2 ||
        targets.has(field.pc)) return undefined;
    const firstAt = skip(at + 2);
    const secondAt = firstAt === undefined ? undefined : skip(firstAt + 1);
    const tail = secondAt === undefined ? undefined : skip(secondAt + 1);
    if (firstAt === undefined || secondAt === undefined || tail === undefined) return undefined;
    const arg1 = insns[firstAt], arg2 = insns[secondAt], call = insns[tail];
    if (arg1?.opcode !== Opcode.MOVE || arg1.a !== global.a + 1 ||
        arg2?.opcode !== Opcode.GETTABLE || arg2.a !== global.a + 2 || arg2.c !== step.a + 2 ||
        call?.opcode !== Opcode.CALL || call.a !== global.a || call.b !== 3 || call.c !== 1 ||
        insns[skip(tail + 1) ?? -1] !== step) return undefined;
    return {key: [global.rawWord, global.aux, field.rawWord, field.aux, arg1.rawWord, arg2.rawWord].join(":"), tail};
  };
  // NAMECALL and its adjacent fixed CALL form one operation. Preserve the
  // receiver and both argument moves exactly, including effectful lookups.
  const methodCall = (at: number, step: DecodedInstruction):
    {key: string; tail: number} | undefined => {
    const [left, right, method, call] = insns.slice(at, at + 4);
    if (left?.opcode !== Opcode.MOVE || right?.opcode !== Opcode.MOVE ||
        method?.opcode !== Opcode.NAMECALL || call?.opcode !== Opcode.CALL ||
        call.a !== method.a || call.b !== 4 || call.c !== 2 ||
        left.a !== call.a + 2 || right.a !== call.a + 3 || call.a <= step.a + 2 ||
        left.b !== step.a + 2 ||
        targets.has(right.pc) || targets.has(method.pc) || targets.has(call.pc)) return undefined;
    const tail = skip(at + 4);
    if (tail === undefined || insns[skip(tail + 4) ?? -1] !== step) return undefined;
    const [g1,g2,w1,w2]=insns.slice(tail,tail+4);
    if (g1?.opcode!==Opcode.GETTABLE || g2?.opcode!==Opcode.GETTABLE ||
        w1?.opcode!==Opcode.SETTABLE || w2?.opcode!==Opcode.SETTABLE ||
        g1.c!==call.a || g2.c!==step.a+2 || g1.b!==g2.b ||
        w1.a!==g1.a || w2.a!==g2.a || w1.b!==g1.b || w2.b!==g1.b ||
        w1.c!==g2.c || w2.c!==g1.c) return undefined;
    return {key:[left.rawWord,right.rawWord,method.rawWord,method.aux,call.rawWord].join(":"),tail};
  };
  const indexedFastCall = (at: number, step: DecodedInstruction):
    {key: string; tail: number} | undefined => {
    const lookup = insns[at], fast = insns[at+1];
    if (lookup?.opcode !== Opcode.GETTABLE || lookup.c !== step.a + 2 ||
        fast?.opcode !== Opcode.FASTCALL2 || fast.aux !== lookup.a ||
        fast.jumpTarget === undefined || fast.c > 8 || targets.has(fast.pc)) return undefined;
    const landing = index.get(fast.jumpTarget);
    if (landing === undefined || landing <= at + 2) return undefined;
    const call = insns[landing - 1]!, fallback = insns.slice(at + 2, landing - 1);
    if (call.opcode !== Opcode.CALL || call.b !== 3 || call.c !== 1 || targets.has(call.pc) ||
        fallback.some(i => targets.has(i.pc) || (i.opcode !== Opcode.MOVE && i.opcode !== Opcode.GETIMPORT))) return undefined;
    const tail=skip(landing);
    if (tail === undefined || insns[tail] !== step) return undefined;
    return {key:[lookup.rawWord,fast.rawWord,fast.aux,...fallback.flatMap(i=>[i.rawWord,i.aux]),call.rawWord].join(":"),tail};
  };
  // A FASTCALL1 may fall back to an open vararg call. Compare the
  // entire packet, including dynamic top setup, rather than assuming the
  // builtin always runs or treating the fallback as a fixed-arity CALL.
  const openFastCall = (at: number, step: DecodedInstruction):
    {key: string; tail: number} | undefined => {
    const [constant, fast, callee, args, call] = insns.slice(at, at + 5);
    if (!proto.isVararg || constant?.opcode !== Opcode.LOADK || fast?.opcode !== Opcode.FASTCALL1 ||
        fast.b !== constant.a || fast.jumpTarget === undefined || callee?.opcode !== Opcode.GETIMPORT ||
        args?.opcode !== Opcode.GETVARARGS || args.b !== 0 || call?.opcode !== Opcode.CALL ||
        call.a !== callee.a || call.b !== 0 || call.c !== 2 || constant.a !== call.a + 1 || args.a !== call.a + 2 ||
        index.get(fast.jumpTarget) !== at + 5 || insns.slice(at + 1, at + 5).some(i => targets.has(i.pc))) return undefined;
    const tail = skip(at + 5);
    if (tail === undefined || !leadsToStep(insns[tail]!, step)) return undefined;
    return {key: [constant.rawWord, fast.rawWord, callee.rawWord, callee.aux, args.rawWord, call.rawWord].join(":"), tail};
  };
  // Keep the fixed fast-call packet adjacent to the following fresh REF
  // initializer. Both the successful and ordinary call paths subsequently
  // initialize the same cell, then enter one proved continuation.
  const fastRefInitializer = (at: number, step: DecodedInstruction):
    {key: string; tail: number} | undefined => {
    const [fast, arg1, arg2, callee, call] = insns.slice(at, at + 5);
    if (fast?.opcode !== Opcode.FASTCALL2K || fast.jumpTarget === undefined ||
        arg1?.opcode !== Opcode.MOVE || arg1.b !== fast.b ||
        arg2?.opcode !== Opcode.LOADK || arg2.d !== fast.aux ||
        callee?.opcode !== Opcode.GETIMPORT || call?.opcode !== Opcode.CALL ||
        call.a !== callee.a || call.b !== 3 || call.c !== 1 || arg1.a !== call.a + 1 || arg2.a !== call.a + 2 ||
        index.get(fast.jumpTarget) !== at + 5 || insns.slice(at + 1, at + 5).some(i => targets.has(i.pc))) return undefined;
    const afterCall = skip(at + 5);
    if (afterCall === undefined) return undefined;
    const [init, creation, cap] = insns.slice(afterCall, afterCall + 3);
    if (init?.opcode !== Opcode.LOADN || init.a !== call.a || init.a <= step.a + 2 ||
        creation?.opcode !== Opcode.NEWCLOSURE || creation.a === init.a ||
        cap?.opcode !== Opcode.CAPTURE || cap.capture?.type !== CaptureType.REF ||
        cap.capture.source !== init.a ||
        prototypes[proto.childProtoIds[creation.d] ?? -1]?.numUpvalues !== 1 ||
        targets.has(creation.pc) || targets.has(cap.pc)) return undefined;
    const tail = skip(afterCall + 3);
    if (tail === undefined || !leadsToStep(insns[tail]!, step)) return undefined;
    return {key: [fast.rawWord, fast.aux, arg1.rawWord, arg2.rawWord, callee.rawWord, callee.aux,
      call.rawWord, init.rawWord, creation.rawWord, cap.rawWord].join(":"), tail};
  };
  const comparison = (at: number | undefined): string | undefined => {
    if (at === undefined) return undefined;
    const test = insns[at];
    if (!test || test.jumpTarget === undefined ||
        (test.opcode !== Opcode.JUMPIFLT && test.opcode !== Opcode.JUMPIFNOTLT &&
         test.opcode !== Opcode.JUMPIFLE && test.opcode !== Opcode.JUMPIFNOTLE)) return undefined;
    const fall = skip(at + 1), taken = skip(index.get(test.jumpTarget));
    if (fall === undefined || taken === undefined || fall === taken) return undefined;
    return [test.opcode, test.a, test.aux, fall, taken].join(":");
  };
  // Do not make an escaping template look like an ordinary fresh source
  // literal. The value must be discarded or overwritten before observation,
  // and there must be no pre-existing open cell for its destination.
  let templateCfg: ReturnType<typeof buildControlFlowGraph> | undefined;
  const templateHasNoOpenRef = (entry: DecodedInstruction): boolean => {
    const reg = entry.a;
    if (!insns.some(i => i.capture?.type === CaptureType.REF && i.capture.source === reg)) return true;
    const cfg = templateCfg ??= buildControlFlowGraph(proto);
    const home = cfg.blockOfPc.get(entry.pc);
    if (home === undefined) return false;
    const work = [{id: home, limit: entry.pc}], seen = new Set<string>();
    while (work.length) {
      const {id, limit} = work.pop()!;
      const key = id + ":" + limit;
      if (seen.has(key)) continue;
      if (seen.size >= 48) return false;
      seen.add(key);
      const block = cfg.blocks[id]!;
      if (block.unreachable) continue;
      let closed = false;
      for (let n = block.instructions.length - 1; n >= 0; n--) {
        const i = block.instructions[n]!;
        if (i.pc >= limit) continue;
        if (i.opcode === Opcode.CLOSEUPVALS && i.a <= reg) { closed = true; break; }
        if (i.capture?.type === CaptureType.REF && i.capture.source === reg) return false;
      }
      if (!closed) for (const id of block.predecessors) work.push({id, limit: Infinity});
    }
    return true;
  };
  const privateTemplateThroughTail = (entry: DecodedInstruction, tail: DecodedInstruction): boolean => {
    if (!templateHasNoOpenRef(entry)) return false;
    const cfg = templateCfg ??= buildControlFlowGraph(proto), reg = entry.a;
    const home = cfg.blockOfPc.get(tail.pc);
    if (home === undefined) return false;
    const work = [{id:home,start:tail.pc}], seen=new Set<string>();
    let budget=640;
    while (work.length) {
      const {id,start}=work.pop()!;
      const key=id+":"+start;
      if (seen.has(key)) continue;
      if (seen.size >= 64) return false;
      seen.add(key);
      const b=cfg.blocks[id]!;
      if (b.unreachable) continue;
      let killed=false;
      let previous: DecodedInstruction | undefined;
      for (let n=0;n<b.instructions.length;n++) {
        const i=b.instructions[n]!;
        if (i.pc < start) continue;
        if (--budget<0 || i.uses.includes(reg) ||
            (i.capture && i.capture.type!==CaptureType.UPVAL && i.capture.source===reg) ||
            i.opcode===Opcode.NATIVECALL || i.opcode===Opcode.BREAK) return false;
        if (isFastCall(i.opcode)) {
          // Treat the atom as both paths, not as one run of the fallback.
          // Neither operand frame may read the old slot; a write in only
          // the fallback does not establish a kill on the fast path.
          const end=b.instructions.findIndex((x,k)=>k>n && x.pc===i.jumpTarget);
          if (end<=n+1 || end>n+8) return false;
          const call=b.instructions[end-1]!;
          const pack=b.instructions[end-2]!;
          if (call.opcode!==Opcode.CALL || call.c===0 ||
              (call.b===0 && (i.opcode!==Opcode.FASTCALL1 || !proto.isVararg ||
                pack.opcode!==Opcode.GETVARARGS || pack.b!==0 || pack.a<call.a+1 || pack.a>reg)) ||
              b.instructions.slice(n+1,end).some(x=>x.uses.includes(reg) ||
                (x!==call && x.opcode!==Opcode.MOVE && x.opcode!==Opcode.LOADK && x.opcode!==Opcode.GETIMPORT &&
                  (x!==pack || call.b!==0 || x.opcode!==Opcode.GETVARARGS)))) return false;
          if (call.defs.includes(reg)) {killed=true;break;}
          n=end-1;
          previous=call;
          continue;
        }
        const open = i.call?.argumentCount==="multret" ? i.a+1 :
          i.opcode===Opcode.SETLIST && i.c===0 ? i.b : i.opcode===Opcode.RETURN && i.b===0 ? i.a : undefined;
        // Below the old slot, an adjacent open producer supplies a new
        // pack. If it is short the slot is not read; if it is long the
        // value read there belongs to the new pack, not the old template.
        if (open !== undefined && open <= reg && (!previous ||
            (previous.call?.resultCount !== "multret" && (previous.opcode!==Opcode.GETVARARGS || previous.b!==0)) ||
            previous.a<open || previous.a>reg)) return false;
        if (i.opcode===Opcode.RETURN ||
            (i.defs.includes(reg) && i.call?.resultCount!=="multret" &&
              !(i.opcode===Opcode.GETVARARGS && i.b===0) && i.opcode!==Opcode.FORGLOOP)) {
          killed=true; break;
        }
        previous=i;
      }
      if (!killed) {
        if (!b.successors.length) return false;
        for (const id of b.successors) work.push({id,start:0});
      }
    }
    return true;
  };
  const templateIsPrivate = (entry: DecodedInstruction, stepAt: number): boolean => {
    const reg = entry.a;
    let at: number | undefined = stepAt + 1;
    let killed = false;
    for (let budget = 0; budget < 12 && at !== undefined; budget++) {
      const i: DecodedInstruction | undefined = insns[at];
      if (!i) break;
      if (i.opcode === Opcode.JUMP || i.opcode === Opcode.JUMPBACK || i.opcode === Opcode.JUMPX) {
        at = index.get(i.jumpTarget!);
        continue; // Inspect the edge, but leave the interrupt check intact.
      }
      if (i.opcode === Opcode.RETURN) {
        killed = i.b !== 0 && !i.uses.includes(reg);
        break;
      }
      if (i.opcode !== Opcode.NOP && i.opcode !== Opcode.LOADNIL && i.opcode !== Opcode.LOADN &&
          i.opcode !== Opcode.LOADK && i.opcode !== Opcode.LOADKX &&
          (i.opcode !== Opcode.LOADB || i.c !== 0)) break;
      if (i.defs.includes(reg)) { killed = true; break; }
      at++;
    }
    return killed && templateHasNoOpenRef(entry);
  };
  // The copied scalar initializes the same inner repeat counter. The
  // prep's extra first test is harmless only when the literal comparison
  // always selects that same body, and its scratch bound is killed there.
  const sameLiteralGuardOpening = (left:number,right:number,step:DecodedInstruction):boolean=>{
    const a=insns[left], b=insns[right];
    if(!a || !b || (a.opcode!==Opcode.LOADN && a.opcode!==Opcode.LOADK) ||
       a.rawWord!==b.rawWord || a.a<=step.a+2) return false;
    const initial=resultOf(a,new Map(),proto);
    if(typeof initial!=="number")return false;
    const guardAt=skip(left+1), body=skip(right+1);
    if(guardAt===undefined || body===undefined) return false;
    const bound=insns[guardAt]!, test=insns[guardAt+1];
    if(guardAt===body){
      // Both loop entries reset the same inner counter and then evaluate
      // the same physical inner test. Require that its exhausted edge
      // belongs to this outer numeric step rather than a reused window.
      if((bound.opcode!==Opcode.LOADN && bound.opcode!==Opcode.LOADK) || bound.a===a.a ||
         bound.a<=step.a+2 || test?.opcode!==Opcode.JUMPIFNOTLT || test.a!==a.a ||
         test.aux!==bound.a) return false;
      const exit=skip(index.get(test.jumpTarget!));
      return exit!==undefined && (insns[exit]===step || leadsToStep(insns[exit]!,step));
    }
    if((bound.opcode!==Opcode.LOADN && bound.opcode!==Opcode.LOADK) || bound.a<=step.a+2 || bound.a===a.a ||
       test?.opcode!==Opcode.JUMPIFNOTLT || test.a!==a.a || test.aux!==bound.a || skip(guardAt+2)!==body ||
       insns.some(i=>i.capture?.type===CaptureType.REF && i.capture.source===bound.a)) return false;
    const limit=resultOf(bound,new Map(),proto), other=skip(index.get(test.jumpTarget!));
    if(typeof limit!=="number" || !(initial<limit) || other===undefined || other===body ||
       (other!==index.get(step.pc) && !leadsToStep(insns[other]!,step)))return false;
    for(const i of insns.slice(body,body+5)){
      if(i.jumpTarget!==undefined || i.uses.includes(bound.a) || i.call ||
         i.capture || i.opcode===Opcode.RETURN || i.opcode===Opcode.NATIVECALL) return false;
      if (i.defs.includes(bound.a)) {
        // The VM assigns DUPCLOSURE's destination before it reads any
        // CAPTURE instructions. Never assume a dynamic result is a kill.
        return i.a === bound.a && (i.opcode === Opcode.LOADN || i.opcode === Opcode.LOADK ||
          i.opcode === Opcode.MOVE || i.opcode === Opcode.DUPCLOSURE);
      }
      if (i.opcode === Opcode.ADDK) {
        if (i.a !== a.a || i.b !== a.a || proto.constants[i.c]?.kind !== "number") return false;
      } else if (i.opcode !== Opcode.MOVE && i.opcode !== Opcode.LOADN &&
                 i.opcode !== Opcode.LOADK && i.opcode !== Opcode.NOP) return false;
    }
    return false;
  };
  const groups = new Map<number, number[]>();
  for (const [at, prep] of insns.entries()) {
    if (prep.opcode !== Opcode.FORNPREP || !insns[at + 1]) continue;
    const group = groups.get(prep.a);
    if (group) group.push(at + 1); else groups.set(prep.a, [at + 1]);
  }
  if (groups.size === 0) return proto;
  let code: Uint32Array | undefined;
  for (const [at, step] of insns.entries()) {
    if (step.opcode !== Opcode.FORNLOOP || step.jumpTarget === undefined) continue;
    const candidates = groups.get(step.a);
    const repeatedAt = index.get(step.jumpTarget);
    if (!candidates || candidates.length > 24 || repeatedAt === undefined || candidates.includes(repeatedAt)) continue;
    const test = comparison(repeatedAt);
    let matching: number[] = [];
    if (test !== undefined) {
      // Both source compare paths reach the same actual destinations, in
      // the same order. This also rules out reused slots in a separate
      // loop without requiring duplicated exit closures to be equivalent.
      matching = candidates.filter(first => comparison(first) === test);
    } else if (insns[repeatedAt]?.opcode === Opcode.NEWCLOSURE) {
      const single = valueClosure(repeatedAt, step);
      const pair = single ? undefined : chainedValueClosure(repeatedAt, step);
      const match = single ? valueClosure : pair ? chainedValueClosure : refClosureGuard;
      const repeated = single ?? pair ?? match(repeatedAt, step);
      matching = repeated ? candidates.filter(first => {
        const entry = match(first, step);
        // An exact store can be duplicated with the allocation rather than
        // already shared. The general packet proof checks both stores and
        // the common real step without merging any closure instances.
        return (entry?.key === repeated.key && entry.tail === repeated.tail) ||
          (single !== undefined && sharesPeeledOpening(first,repeatedAt,step));
      }) : candidates.filter(first => sharesPeeledOpening(first, repeatedAt, step));
    } else if (insns[repeatedAt]?.opcode === Opcode.GETVARARGS) {
      // A fixed vararg read, closure and fresh table may be copied as the
      // peeled numeric-for entry. Keep the exact closure opcode/constant
      // (a cached closure is not interchangeable with a fresh allocation).
      const packet = (from:number) => {
        const [args,closure,table]=insns.slice(from,from+3);
        if(args?.opcode!==Opcode.GETVARARGS || args.b<2 ||
           (closure?.opcode!==Opcode.NEWCLOSURE && closure?.opcode!==Opcode.DUPCLOSURE) ||
           table?.opcode!==Opcode.DUPTABLE || args.a<=step.a+2 || closure.a<=step.a+2 || table.a<=step.a+2 ||
           targets.has(closure.pc) || targets.has(table.pc))return undefined;
        const template=proto.constants[closure.d];
        if(closure.opcode===Opcode.DUPCLOSURE && template?.kind!=="closure")return undefined;
        const child=closure.opcode===Opcode.DUPCLOSURE && template?.kind==="closure"
          ? template.protoId : proto.childProtoIds[closure.d];
        if(prototypes[child??-1]?.numUpvalues!==0)return undefined;
        const tail=skip(from+3);
        if(tail===undefined || !leadsToStep(insns[tail]!,step))return undefined;
        return {key:[args.rawWord,closure.rawWord,table.rawWord].join(':'),tail};
      };
      const repeated=packet(repeatedAt);
      if(repeated)matching=candidates.filter(from=>{
        const first=packet(from);
        return first?.key===repeated.key && first.tail===repeated.tail;
      });
    } else if (insns[repeatedAt]?.opcode === Opcode.LOADK) {
      const closure = refClosureStore(repeatedAt, step);
      const match = closure ? refClosureStore : openFastCall;
      const repeated = closure ?? match(repeatedAt, step);
      matching = repeated ? candidates.filter(first => {
        const entry = match(first, step);
        return entry?.key === repeated.key && entry.tail === repeated.tail;
      }) : candidates.filter(first => sharesPeeledOpening(first, repeatedAt, step) ||
        sameLiteralGuardOpening(first,repeatedAt,step));
    } else if (insns[repeatedAt]?.opcode === Opcode.DUPCLOSURE) {
      // The VM chooses the closure from this very same constant entry and
      // compares its environment to the current closure. Do not replace
      // the instruction with NEWCLOSURE or equate different template slots.
      const repeated = insns[repeatedAt]!;
      const template = proto.constants[repeated.d];
      if (template?.kind !== "closure" || prototypes[template.protoId]?.numUpvalues !== 0 ||
          repeated.a <= step.a + 2) continue;
      matching = candidates.filter(first => {
        const entry = insns[first]!;
        if (entry.rawWord !== repeated.rawWord) return false;
        let left=first+1,right=repeatedAt+1;
        for (let n=0;n<=6;n++) {
          const l=skip(left),r=skip(right);
          if (l===undefined || r===undefined) return false;
          if (l===r) {
            if (!leadsToStep(insns[l]!,step)) return false;
            const privateAt=(source:DecodedInstruction)=>l===at
              ? templateIsPrivate(source,at) : privateTemplateThroughTail(source,insns[l]!);
            return privateAt(entry) && privateAt(repeated);
          }
          const x=insns[l]!,y=insns[r]!;
          if (x.rawWord!==y.rawWord || x.aux!==y.aux || x.a===entry.a ||
              (x.opcode!==Opcode.LOADN && x.opcode!==Opcode.LOADK && x.opcode!==Opcode.LOADKX &&
                x.opcode!==Opcode.LOADNIL && (x.opcode!==Opcode.LOADB || x.c!==0))) return false;
          left=l+1;
          right=r+1;
        }
        return false;
      });
    } else if (insns[repeatedAt]?.opcode === Opcode.GETGLOBAL) {
      const repeated = calleeLookup(repeatedAt, step);
      matching = repeated ? candidates.filter(first => {
        const entry = calleeLookup(first, step);
        return entry?.key === repeated.key && entry.tail === repeated.tail;
      }) : candidates.filter(first => sharesPeeledOpening(first, repeatedAt, step));
    } else if (insns[repeatedAt]?.opcode === Opcode.MOVE) {
      const repeated = methodCall(repeatedAt, step);
      // A copied register can open a whole local argument/guard packet,
      // not just the special NAMECALL shape. The general matcher still
      // requires identical operations and the same ordered destinations.
      matching = repeated ? candidates.filter(first => {
        const entry = methodCall(first, step);
        return entry?.key === repeated.key && entry.tail === repeated.tail;
      }) : candidates.filter(first => sharesPeeledOpening(first, repeatedAt, step, true));
    } else if (insns[repeatedAt]?.opcode === Opcode.NAMECALL || insns[repeatedAt]?.opcode === Opcode.MULK ||
        insns[repeatedAt]?.opcode === Opcode.GETIMPORT || insns[repeatedAt]?.opcode === Opcode.LOADN ||
        insns[repeatedAt]?.opcode === Opcode.LOADB || insns[repeatedAt]?.opcode === Opcode.NEWTABLE) {
      matching = candidates.filter(first => sharesPeeledOpening(first, repeatedAt, step) ||
        sameLiteralGuardOpening(first, repeatedAt, step));
    } else if (insns[repeatedAt]?.opcode === Opcode.FASTCALL1 &&
        insns[(index.get(insns[repeatedAt]!.jumpTarget!) ?? -1)-1]?.call?.argumentCount === "multret") {
      // Open fallback arguments must be supplied by the adjacent vararg pack
      // proved by openingPacket; keep both the fast and ordinary paths.
      matching = candidates.filter(first => sharesPeeledOpening(first,repeatedAt,step));
    } else if (insns[repeatedAt]?.opcode === Opcode.FASTCALL2 || insns[repeatedAt]?.opcode === Opcode.FASTCALL2K) {
      const repeated = fastRefInitializer(repeatedAt, step);
      matching = repeated ? candidates.filter(first => {
        const entry = fastRefInitializer(first, step);
        return entry?.key === repeated.key && entry.tail === repeated.tail;
      }) : candidates.filter(first => sharesPeeledOpening(first, repeatedAt, step));
    } else if (insns[repeatedAt]?.opcode === Opcode.GETTABLE) {
      const repeated = indexedFastCall(repeatedAt, step);
      matching = repeated ? candidates.filter(first => {
        const entry = indexedFastCall(first, step);
        return entry?.key === repeated.key && entry.tail === repeated.tail;
      }) : candidates.filter(first => sharesPeeledOpening(first, repeatedAt, step));
    } else if (insns[repeatedAt]?.opcode === Opcode.GETUPVAL) {
      matching = candidates.filter(first => sharesPeeledOpening(first, repeatedAt, step));
    } else {
      const repeated = packet(repeatedAt), common = repeated && insns[repeated.tail];
      // Retain the original specialized SETTABLE path. A fixed FASTCALL1
      // can also open a wider packet, provided the ordinary fallback,
      // guarded operands/destinations, and real continuation all match.
      const directStore = common?.opcode === Opcode.SETTABLE && common.jumpTarget === undefined &&
        repeated !== undefined && skip(repeated.tail + 1) === at;
      const widerFastCall = insns[repeatedAt]?.opcode === Opcode.FASTCALL1;
      if (!directStore && !widerFastCall) continue;
      matching = candidates.filter(first => {
        const entry = directStore ? packet(first) : undefined;
        return (repeated !== undefined && entry?.key === repeated.key && entry.tail === repeated.tail) ||
          (widerFastCall && sharesPeeledOpening(first, repeatedAt, step));
      });
    }
    if (matching.length !== 1) continue;
    const offset = insns[matching[0]!]!.pc - step.pc - 1;
    if (offset < -32768 || offset > 32767) continue;
    code ??= proto.code.slice();
    code[step.pc] = encodeAd(step.opcode, step.a, offset);
  }
  if (!code) return proto;
  const instructions = decodeCodeStream(code, proto.constants.length);
  for (const [i, insn] of instructions.entries()) insn.originalPc = insns[i]!.originalPc ?? insns[i]!.pc;
  return {...proto, code, instructions};
}

/** Factor the same terminal ref-cell initialization and comparison out of
 * both arms of a diamond. The earlier path-specific effects stay in their
 * own arms; both paths still assign the same cell and evaluate the
 * same possibly effectful comparison. */
function factorRefGuardArms(proto: Prototype, prototypes: readonly Prototype[]): Prototype {
  if (proto.locals.length || proto.feedback.length || !proto.instructions.some(i => i.opcode === Opcode.NEWCLOSURE)) return proto;
  const cfg = buildControlFlowGraph(proto);
  const protectedPc = new Set<number>(), protectedWindow = new Set<number>();
  for (const i of proto.instructions) {
    if (i.jumpTarget === undefined) continue;
    protectedPc.add(i.jumpTarget);
    if (isFastCall(i.opcode) || i.opcode === Opcode.FINCONSTRUCT || i.opcode === Opcode.LOADB)
      for (let pc = i.pc; pc <= i.jumpTarget; pc++) {
        protectedPc.add(pc);
        protectedWindow.add(pc);
      }
  }
  const pure = (id: number | undefined): number | undefined => {
    const seen = new Set<number>();
    while (id !== undefined && seen.size < 8 && !seen.has(id)) {
      seen.add(id);
      const b = cfg.blocks[id];
      if (!b || b.unreachable) return undefined;
      if (b.instructions.some(i => i.opcode === Opcode.JUMPBACK || i.opcode === Opcode.JUMPX)) return undefined;
      if (b.successors.length !== 1 || !b.instructions.every(i => i.opcode === Opcode.NOP || i.opcode === Opcode.JUMP)) {
        return id;
      }
      id = b.successors[0];
    }
    return undefined;
  };
  const read = (b: (typeof cfg.blocks)[number]) => {
    const [init, closure, capture, update, limit, test] = b.instructions.slice(-6);
    if (init?.opcode !== Opcode.LOADN || protectedWindow.has(init.pc) || closure?.opcode !== Opcode.NEWCLOSURE ||
        capture?.opcode !== Opcode.CAPTURE || capture.capture?.type !== CaptureType.REF ||
        capture.capture.source !== init.a || closure.a === init.a ||
        prototypes[proto.childProtoIds[closure.d] ?? -1]?.numUpvalues !== 1 ||
        update?.opcode !== Opcode.SUBK || update.a !== init.a || update.b !== init.a ||
        limit?.opcode !== Opcode.LOADK || test?.opcode !== Opcode.JUMPIFLT ||
        test.a !== limit.a || test.aux !== init.a ||
        [closure, capture, update, limit, test].some(i => protectedPc.has(i.pc))) return undefined;
    const taken = pure(b.branch), fall = pure(b.fallthrough);
    if (taken === undefined || fall === undefined || fall === taken) return undefined;
    return {init, key: [init.rawWord, closure.rawWord, capture.rawWord, update.rawWord,
      limit.rawWord, test.a, test.aux, taken, fall].join(":")};
  };
  let code: Uint32Array | undefined;
  for (const parent of cfg.blocks) {
    if (parent.unreachable || parent.successors.length !== 2) continue;
    const left = cfg.blocks[parent.successors[0]!]!, right = cfg.blocks[parent.successors[1]!]!;
    if (left.unreachable || right.unreachable || left.predecessors.length !== 1 || right.predecessors.length !== 1 ||
        left.predecessors[0] !== parent.id || right.predecessors[0] !== parent.id) continue;
    const a = read(left), b = read(right);
    if (!a || !b || a.key !== b.key) continue;
    const target = a.init.pc < b.init.pc ? a.init : b.init;
    const clone = target === a.init ? b.init : a.init;
    if (code && (code[clone.pc] !== proto.code[clone.pc] || code[target.pc] !== proto.code[target.pc])) continue;
    const offset = target.pc - clone.pc - 1;
    if (offset < -32768 || offset > 32767) continue;
    code ??= proto.code.slice();
    code[clone.pc] = encodeAd(Opcode.JUMP, 0, offset);
  }
  if (!code) return proto;
  const instructions = decodeCodeStream(code, proto.constants.length);
  for (const [i, insn] of instructions.entries()) insn.originalPc = proto.instructions[i]!.originalPc ?? proto.instructions[i]!.pc;
  return {...proto, code, instructions};
}

/** Each arm may finish by allocating the very same shaped empty table.
 * Keep the original per-arm effects, and share only that allocation and
 * its identical scalar setup before the common constructor writes. */
function factorPrivateConstructorArms(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length || !proto.instructions.some(i =>
    i.opcode === Opcode.SETLIST && i.c === 0)) return proto;
  const cfg=buildControlFlowGraph(proto), targets=new Set<number>(), pinned=new Set<number>();
  const ref=new Set<number>();
  for (const i of proto.instructions) {
    if (i.capture?.type===CaptureType.REF) ref.add(i.capture.source);
    if (i.jumpTarget===undefined) continue;
    targets.add(i.jumpTarget);
    if (isFastCall(i.opcode) || i.opcode===Opcode.FINCONSTRUCT || i.opcode===Opcode.LOADB)
      for (let pc=i.pc;pc<=i.jumpTarget;pc++) pinned.add(pc);
  }
  const noOpenCell=(entry: DecodedInstruction):boolean=>{
    if (!ref.has(entry.a)) return true;
    const home=cfg.blockOfPc.get(entry.pc);
    if (home===undefined) return false;
    const pending=[{id:home,limit:entry.pc}], seen=new Set<string>();
    while (pending.length) {
      const {id,limit}=pending.pop()!;
      const guard=id+":"+limit;
      if (seen.has(guard)) continue;
      if (seen.size>=96) return false;
      seen.add(guard);
      const b=cfg.blocks[id]!;
      if (b.unreachable) continue;
      let closed=false;
      for (let n=b.instructions.length-1;n>=0;n--) {
        const i=b.instructions[n]!;
        if (i.pc>=limit) continue;
        if (i.opcode===Opcode.CLOSEUPVALS && i.a<=entry.a) {closed=true;break;}
        if (i.capture?.type===CaptureType.REF && i.capture.source===entry.a) return false;
      }
      if (!closed) for (const id of b.predecessors) pending.push({id,limit:Infinity});
    }
    return true;
  };
  for (const join of cfg.blocks) {
    if (join.unreachable || join.predecessors.length!==2) continue;
    const blocks=join.predecessors.map(id=>cfg.blocks[id]!);
    if (blocks.some(b=>b.unreachable || b.successors.length!==1)) continue;
    const read=(b:typeof blocks[number])=>{
      const last=b.instructions.at(-1);
      if (last?.opcode===Opcode.JUMPX || last?.opcode===Opcode.JUMPBACK) return undefined;
      const jump=last?.opcode===Opcode.JUMP;
      const key=b.instructions.at(jump?-2:-1), table=b.instructions.at(jump?-3:-2);
      if (table?.opcode!==Opcode.NEWTABLE || (key?.opcode!==Opcode.LOADK && key?.opcode!==Opcode.GETGLOBAL) ||
          key.a===table.a || targets.has(key.pc) || (jump && (!last || pinned.has(last.pc) || pinned.has(table.pc)))) return undefined;
      return {table,key,jump};
    };
    const a=read(blocks[0]!), b=read(blocks[1]!);
    if (!a || !b || a.jump===b.jump || a.table.rawWord!==b.table.rawWord || a.table.aux!==b.table.aux ||
        a.key.rawWord!==b.key.rawWord || a.key.aux!==b.key.aux) continue;
    const [clone,shared]=a.jump?[a,b]:[b,a];
    if (shared.key.pc+shared.key.width!==join.startPc) continue;
    const reg=shared.table.a;
    const first=join.instructions.find(i=>i.uses.includes(reg)||i.defs.includes(reg));
    if (!first || (shared.key.opcode===Opcode.LOADK
      ? first.opcode!==Opcode.SETTABLE || first.b!==reg || first.c!==shared.key.a
      : first.opcode!==Opcode.SETLIST || first.a!==reg || first.c!==0)) continue;
    // The detached suffix is only useful when the single common
    // continuation completes the same list, without observing the allocation.
    let hasOpenList=false;
    for (const i of join.instructions) {
      if (i.pc<first.pc) {
        if ((i.call?.argumentCount==="multret" && i.a+1<=reg) ||
            (i.call?.resultCount==="multret" && i.a<=reg) ||
            (i.opcode===Opcode.GETVARARGS && i.b===0 && i.a<=reg)) break;
        continue;
      }
      if (i.opcode===Opcode.SETLIST && i.a===reg && i.c===0 && i.b>reg) {hasOpenList=true;break;}
      if ((i.call?.argumentCount==="multret" && i.a+1<=reg) ||
          (i.call?.resultCount==="multret" && i.a<=reg) ||
          (i.opcode===Opcode.GETVARARGS && i.b===0 && i.a<=reg) ||
          (i.opcode===Opcode.SETLIST && i.c===0 && i.b<=reg) ||
          i.defs.includes(reg) || (i.uses.includes(reg) &&
          (i.opcode!==Opcode.SETLIST || i.a!==reg) && (i.opcode!==Opcode.SETTABLE || i.b!==reg || i.a===reg || i.c===reg))) break;
    }
    if (!hasOpenList || !noOpenCell(clone.table) || !noOpenCell(shared.table)) continue;
    const offset=shared.table.pc-clone.table.pc-1;
    if (offset < -32768 || offset > 32767) continue;
    const code=proto.code.slice();
    code[clone.table.pc]=encodeAd(Opcode.JUMP,0,offset);
    code[clone.table.pc+1]=encodeAbc(Opcode.NOP,0,0,0);
    const origins=new Map(proto.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
    const instructions=decodeCodeStream(code,proto.constants.length);
    for (const i of instructions) i.originalPc=origins.get(i.pc)??clone.table.originalPc??clone.table.pc;
    return {...proto,code,instructions};
  }
  return proto;
}

/** A rotated repeat can have two first-trip entries and one physical
 * polling backedge. Share the exact counter update and condition with the
 * backedge target, without rewriting the real interrupting instruction. */
function factorClosedRepeatGate(proto:Prototype, prototypes:readonly Prototype[]):Prototype {
  if (proto.locals.length || proto.feedback.length || !proto.instructions.some(i=>i.opcode===Opcode.DUPCLOSURE)) return proto;
  const cfg=buildControlFlowGraph(proto), targeted=new Set<number>(), pinned=new Set<number>();
  for (const i of proto.instructions) {
    if (i.jumpTarget===undefined) continue;
    targeted.add(i.jumpTarget);
    if (isFastCall(i.opcode) || i.opcode===Opcode.FINCONSTRUCT || i.opcode===Opcode.LOADB)
      for(let pc=i.pc;pc<=i.jumpTarget;pc++) pinned.add(pc);
  }
  const ordinary=(id:number|undefined):number|undefined=>{
    const seen=new Set<number>();
    while(id!==undefined && seen.size<4 && !seen.has(id)){
      seen.add(id);
      const b=cfg.blocks[id]!;
      if (b.unreachable) return undefined;
      if (b.successors.length!==1 || !b.instructions.every(i=>i.opcode===Opcode.JUMP || i.opcode===Opcode.NOP)) return id;
      id=b.successors[0];
    }
    return undefined;
  };
  const read=(b:(typeof cfg.blocks)[number])=>{
    const [update,load,capture,bound,test]=b.instructions.slice(-5);
    if (update?.opcode!==Opcode.ADDK || update.a!==update.b ||
        load?.opcode!==Opcode.DUPCLOSURE || load.a===update.a ||
        capture?.opcode!==Opcode.CAPTURE || capture.capture?.type!==CaptureType.VAL ||
        capture.capture.source===load.a || capture.capture.source===update.a ||
        bound?.opcode!==Opcode.LOADN || bound.a===load.a || bound.a===update.a ||
        test?.opcode!==Opcode.JUMPIFLE || test.a!==bound.a || test.aux!==update.a ||
        [load,capture,bound,test].some(i=>targeted.has(i.pc))) return undefined;
    const yes=ordinary(b.branch),no=ordinary(b.fallthrough);
    if (yes===undefined || no===undefined || yes===no) return undefined;
    return {update,load,yes,no,key:[update.rawWord,load.rawWord,capture.rawWord,bound.rawWord,test.a,test.aux,yes,no].join(":")};
  };
  for(const root of cfg.blocks){
    if(root.unreachable || root.instructions.length!==5) continue;
    const chosen=read(root);
    if(!chosen) continue;
    const latch=cfg.blocks[chosen.no]!, exit=cfg.blocks[chosen.yes]!;
    if(latch.successors.length!==1 || latch.successors[0]!==root.id || latch.instructions.length!==1 ||
       latch.instructions[0]?.opcode!==Opcode.JUMPBACK) continue;
    // The mutable cached capture is never observed. The concrete slot is
    // loaded only in these two packets, with no open cell for its register.
    const slot=chosen.load.d, dest=chosen.load.a, k=proto.constants[slot];
    if(k?.kind!=="closure" || prototypes[k.protoId]?.numUpvalues!==1 ||
       proto.instructions.filter(i=>i.opcode===Opcode.DUPCLOSURE&&i.d===slot).length!==2 ||
       proto.instructions.some(i=>i.capture?.type===CaptureType.REF && i.capture.source===dest)) continue;
    const first=exit.instructions[0];
    if(!first || (first.opcode!==Opcode.GETIMPORT && first.opcode!==Opcode.GETGLOBAL &&
       first.opcode!==Opcode.LOADN && first.opcode!==Opcode.LOADK) || first.a!==dest) continue;
    const candidates=exit.predecessors.map(id=>cfg.blocks[id]!).filter(b=>b!==root && !b.unreachable).flatMap(b=>{
      const entry=read(b);
      return entry?.key===chosen.key && entry.update.pc!==b.startPc && !targeted.has(entry.update.pc) && !pinned.has(entry.update.pc)
        ? [entry] : [];
    });
    if(candidates.length!==1) continue;
    const source=candidates[0]!.update;
    const offset=chosen.update.pc-source.pc-1;
    if(offset< -32768 || offset>32767) continue;
    const code=proto.code.slice();code[source.pc]=encodeAd(Opcode.JUMP,0,offset);
    const instructions=decodeCodeStream(code,proto.constants.length);
    for(const [j,i] of instructions.entries()) i.originalPc=proto.instructions[j]!.originalPc??proto.instructions[j]!.pc;
    return {...proto,code,instructions};
  }
  return proto;
}

/** An open pack is not a scalar phi. If each arm ends in the exact same
 * callee move and open CALL, share that suffix before the same open-argument
 * consumer; the MOVE and both original calls still run in their original
 * order with the same registers and dynamic top. */
function factorOpenArgumentEntries(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length || !proto.instructions.some(i =>
      i.opcode === Opcode.CALL && i.b === 0)) return proto;
  const cfg = buildControlFlowGraph(proto);
  const pinned = new Set<number>(), branchTargets = new Set<number>();
  let highestRef = -1;
  for (const i of proto.instructions) {
    if (i.capture?.type === CaptureType.REF) highestRef = Math.max(highestRef, i.capture.source);
    if (i.jumpTarget === undefined) continue;
    branchTargets.add(i.jumpTarget);
    if (isFastCall(i.opcode) || i.opcode === Opcode.FINCONSTRUCT || i.opcode === Opcode.LOADB)
      for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
  }
  for (const join of cfg.blocks) {
    const consumer = join.instructions[0];
    if (join.unreachable || consumer?.opcode !== Opcode.CALL || consumer.b !== 0 || pinned.has(consumer.pc)) continue;
    const preds = join.predecessors.map(n => cfg.blocks[n]!).filter(b => !b.unreachable);
    if (preds.length !== 2 || preds.some(b => b.successors.length !== 1)) continue;
    const readSuffix = (b: typeof preds[number]) => {
      const last = b.instructions.at(-1);
      if (!last || last.opcode === Opcode.JUMPX || last.opcode === Opcode.JUMPBACK) return undefined;
      const jumps = last.opcode === Opcode.JUMP;
      const call = jumps ? b.instructions.at(-2) : last;
      const move = b.instructions.at(jumps ? -3 : -2);
      if (call?.opcode !== Opcode.CALL || call.c !== 0 || call.b === 0 || move?.opcode !== Opcode.MOVE ||
          call.a !== move.a || call.a <= consumer.a || call.a <= highestRef || move.b >= move.a ||
          branchTargets.has(call.pc) || pinned.has(move.pc) || pinned.has(call.pc) || (jumps && pinned.has(last.pc))) return undefined;
      return {call, move, jumps};
    };
    const a = readSuffix(preds[0]!), b = readSuffix(preds[1]!);
    if (!a || !b || a.jumps === b.jumps || a.call.rawWord !== b.call.rawWord || a.move.rawWord !== b.move.rawWord) continue;
    const [clone, shared] = a.jumps ? [a, b] : [b, a];
    if (shared.call.pc + shared.call.width !== consumer.pc) continue;
    const offset = shared.move.pc - clone.move.pc - 1;
    if (offset < -32768 || offset > 32767) continue;
    const code = proto.code.slice();
    code[clone.move.pc] = encodeAd(Opcode.JUMP, 0, offset);
    const instructions = decodeCodeStream(code, proto.constants.length);
    for (const [j,i] of instructions.entries()) i.originalPc = proto.instructions[j]!.originalPc ?? proto.instructions[j]!.pc;
    return {...proto, code,instructions};
  }
  return proto;
}

/** Keep the dynamic top from a copied GETVARARGS at an open-call join.
 * Share the exact environment lookup and first argument, not a scalar
 * projection of the variable number of arguments. */
function factorOpenVarargArgumentEntries(proto: Prototype): Prototype {
  if (!proto.isVararg || proto.locals.length || proto.feedback.length ||
      !proto.instructions.some(i => i.opcode === Opcode.GETVARARGS && i.b === 0)) return proto;
  const cfg = buildControlFlowGraph(proto), targets = new Set<number>(), pinned = new Set<number>();
  let highestRef = -1;
  for (const i of proto.instructions) {
    if (i.capture?.type === CaptureType.REF) highestRef = Math.max(highestRef, i.capture.source);
    if (i.jumpTarget === undefined) continue;
    targets.add(i.jumpTarget);
    if (isFastCall(i.opcode) || i.opcode === Opcode.FINCONSTRUCT || i.opcode === Opcode.LOADB)
      for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
  }
  for (const join of cfg.blocks) {
    const call = join.instructions[0];
    if (join.unreachable || call?.opcode !== Opcode.CALL || call.b !== 0 || call.a <= highestRef ||
        pinned.has(call.pc)) continue;
    const preds = join.predecessors.map(id => cfg.blocks[id]!).filter(b => !b.unreachable);
    if (preds.length !== 2 || preds.some(b => b.successors.length !== 1)) continue;
    const read = (b: typeof preds[number]) => {
      const last = b.instructions.at(-1);
      if (!last || last.opcode === Opcode.JUMPX || last.opcode === Opcode.JUMPBACK) return undefined;
      const jump = last.opcode === Opcode.JUMP;
      const pack = jump ? b.instructions.at(-2) : last;
      const first = b.instructions.at(jump ? -3 : -2), callee = b.instructions.at(jump ? -4 : -3);
      if (callee?.opcode !== Opcode.GETGLOBAL || callee.a !== call.a ||
          first?.opcode !== Opcode.LOADK || first.a !== call.a + 1 ||
          pack?.opcode !== Opcode.GETVARARGS || pack.b !== 0 || pack.a !== call.a + 2 ||
          targets.has(first.pc) || targets.has(pack.pc) || (jump && (pinned.has(callee.pc) || pinned.has(last.pc)))) return undefined;
      return {callee, first, pack, jump};
    };
    const a = read(preds[0]!), b = read(preds[1]!);
    if (!a || !b || a.jump === b.jump || a.callee.rawWord !== b.callee.rawWord || a.callee.aux !== b.callee.aux ||
        a.first.rawWord !== b.first.rawWord || a.pack.rawWord !== b.pack.rawWord) continue;
    const [clone, shared] = a.jump ? [a,b] : [b,a];
    if (shared.pack.pc + shared.pack.width !== call.pc) continue;
    const offset = shared.callee.pc - clone.callee.pc - 1;
    if (offset < -32768 || offset > 32767) continue;
    const code = proto.code.slice();
    code[clone.callee.pc] = encodeAd(Opcode.JUMP, 0, offset);
    // GETGLOBAL occupied two words. Keep all remaining branch offsets
    // fixed and make its former auxiliary word an inert instruction.
    code[clone.callee.pc + 1] = encodeAbc(Opcode.NOP, 0, 0, 0);
    const originals = new Map(proto.instructions.map(i => [i.pc, i.originalPc ?? i.pc]));
    const instructions = decodeCodeStream(code, proto.constants.length);
    for (const i of instructions) i.originalPc = originals.get(i.pc) ?? clone.callee.originalPc ?? clone.callee.pc;
    return {...proto, code, instructions};
  }
  return proto;
}

/** A numeric step can revisit a dispatch guard whose operand was fixed in
 * that preparation and never changes on any route back to the step. Prove
 * the selected branch is exactly the first-trip entry; do not globally seed
 * or fold the real loop's guard. Other entries keep the original test. */
function linkInvariantNumericGuard(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length || !proto.instructions.some(i => i.opcode === Opcode.FORNLOOP)) return proto;
  const targetPcs = new Map(proto.instructions.map(i => [i.pc, i]));
  const eligible = proto.instructions.some(i => {
    if (i.opcode !== Opcode.FORNLOOP) return false;
    const opcode = targetPcs.get(i.jumpTarget ?? -1)?.opcode;
    return opcode === Opcode.JUMPIF || opcode === Opcode.JUMPIFNOT;
  });
  if (!eligible) return proto;
  const cfg = buildControlFlowGraph(proto), dom = computeDominators(cfg);
  const captured = new Set(proto.instructions.flatMap(i => i.capture?.type === CaptureType.REF ? [i.capture.source] : []));
  const pinned = new Set<number>();
  for (const i of proto.instructions) if (i.jumpTarget !== undefined &&
      (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT))
    for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
  const preps = cfg.blocks.filter(block => !block.unreachable && block.instructions.at(-1)?.opcode === Opcode.FORNPREP);
  let code: Uint32Array | undefined;
  for (const block of cfg.blocks) {
    const step = block.instructions.at(-1);
    if (block.unreachable || step?.opcode !== Opcode.FORNLOOP || block.branch === undefined ||
        step.jumpTarget === undefined || pinned.has(step.pc)) continue;
    const testBlock = cfg.blocks[block.branch]!, test = testBlock.instructions[0];
    if (!test || testBlock.instructions.length !== 1 ||
        (test.opcode !== Opcode.JUMPIF && test.opcode !== Opcode.JUMPIFNOT) || test.a >= step.a ||
        captured.has(test.a) || pinned.has(test.pc)) continue;
    const candidates = preps.filter(prep => dom.dominates(prep.id, block.id) &&
        prep.instructions.at(-1)!.a === step.a && prep.fallthrough !== undefined);
    for (const prep of candidates) {
      const state: Facts = new Map();
      for (const insn of prep.instructions) transfer(insn, state, proto, captured);
      if (!state.has(test.a)) continue;
      const direction = branchOf(test, state, proto);
      const firstTrip = prep.fallthrough;
      if (firstTrip === undefined || (direction ? testBlock.branch : testBlock.fallthrough) !== firstTrip) continue;
      const seen = new Set<number>(), todo = [block.id];
      let safe = true;
      while (todo.length) {
        const id = todo.pop()!;
        if (id === prep.id || seen.has(id) || cfg.blocks[id]!.unreachable) continue;
        if (seen.size >= 64 || !dom.dominates(prep.id, id) || cfg.blocks[id]!.instructions.some(insn =>
            insn.defs.includes(test.a) || (insn.call && insn.a <= test.a) ||
            (insn.opcode === Opcode.GETVARARGS && insn.b === 0 && insn.a <= test.a))) { safe = false; break; }
        seen.add(id);
        todo.push(...cfg.blocks[id]!.predecessors);
      }
      if (!safe) continue;
      const head = cfg.blocks[firstTrip]!.startPc, offset = head - step.pc - 1;
      if (head === step.jumpTarget || offset < -32768 || offset > 32767) continue;
      code ??= proto.code.slice();
      code[step.pc] = encodeAd(step.opcode, step.a, offset);
      break;
    }
  }
  if (!code) return proto;
  const instructions = decodeCodeStream(code, proto.constants.length);
  for (const [j,i] of instructions.entries()) i.originalPc = proto.instructions[j]!.originalPc ?? proto.instructions[j]!.pc;
  return {...proto,code,instructions};
}

/** Rejoin copies of the same iterator-exit test, not the prep instructions
 * that supply its register inputs. One alternative can otherwise appear to
 * break while the other takes a shared function return. */
function shareNumericLatchTests(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length || !proto.instructions.some(i => i.opcode === Opcode.FORNLOOP))
    return proto;
  const cfg = buildControlFlowGraph(proto);
  let loops: NaturalLoop[] | undefined;
  const pinned = new Set<number>();
  for (const i of proto.instructions) if (i.jumpTarget !== undefined &&
      (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT))
    for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
  const ordinary = (id: number | undefined): number | undefined => {
    for (let n = 0; n < 6 && id !== undefined; n++) {
      const b = cfg.blocks[id]!;
      if (!b.instructions.every(i => i.opcode === Opcode.JUMP || i.opcode === Opcode.NOP)) return id;
      if (b.successors.length !== 1 || b.instructions.some(i => pinned.has(i.pc))) return undefined;
      id = b.successors[0];
    }
    return undefined;
  };
  type Test = {insn: DecodedInstruction; inputs: number};
  const groups = new Map<string, Test[]>();
  for (const b of cfg.blocks) {
    const t = b.instructions.at(-1);
    if (b.unreachable || !t || (t.opcode !== Opcode.JUMPIFEQ && t.opcode !== Opcode.JUMPIFNOTEQ) ||
        pinned.has(t.pc) || pinned.has(t.pc+1) || t.width !== 2) continue;
    const fall = ordinary(b.fallthrough), branch = ordinary(b.branch);
    if (fall === undefined || branch === undefined || fall === branch) continue;
    const branchIsStep = cfg.blocks[branch]!.instructions.at(-1)?.opcode === Opcode.FORNLOOP;
    let owner: number | undefined;
    if (!branchIsStep) {
      loops ??= findNaturalLoops(cfg, computeDominators(cfg)).filter(loop => loop.kind === "numeric-for")
        .sort((a,b) => a.blocks.length - b.blocks.length);
      // A shared test may gate two routes in the same enclosing iteration,
      // not just target the iterator step directly. Use the exact loop
      // identity and insist both destinations remain inside that region.
      owner = loops.find(loop => loop.blocks.includes(b.id) && loop.blocks.includes(fall) &&
        loop.blocks.includes(branch))?.header;
      if (owner === undefined) continue;
    }
    const key = [owner,t.opcode,t.a,t.aux,fall,branch].join(":");
    const group = groups.get(key), item={insn:t,inputs:b.predecessors.filter(p=>!cfg.blocks[p]!.unreachable).length};
    if (group) group.push(item); else groups.set(key,[item]);
  }
  let code: Uint32Array | undefined;
  for (const group of groups.values()) {
    if (group.length !== 2) continue;
    group.sort((a,b)=>b.inputs-a.inputs);
    const [shared,clone] = group as [Test,Test];
    if (shared.inputs <= clone.inputs) continue;
    const pc=clone.insn.pc, offset=shared.insn.pc-pc-1;
    if (offset < -32768 || offset > 32767) continue;
    code ??= proto.code.slice();
    code[pc]=encodeAd(Opcode.JUMP,0,offset);
    code[pc+1]=0; // The former AUX word is now an unreachable NOP.
  }
  if (!code) return proto;
  const old = new Map(proto.instructions.map(i=>[i.pc,i]));
  const instructions = decodeCodeStream(code,proto.constants.length);
  for (const i of instructions) i.originalPc=old.get(i.pc)?.originalPc ?? i.pc;
  return {...proto,code,instructions};
}

/** Source debug aliases can be nested (including inlined parameters).
 * Two scopes in one slot that cross without nesting are contradictory.
 * Half-open intervals keep touching and zero-length ranges legal. A live
 * source local also cannot be named after a reserved Luau keyword. */
function hasUnusableLocalDebugInfo(prototype: Prototype): boolean {
  const byRegister = new Map<number, number[]>();
  const ranges = prototype.locals.filter(local => local.endPc > local.startPc);
  ranges.sort((a, b) => a.startPc - b.startPc || b.endPc - a.endPc);
  for (const local of ranges) {
    if (isReservedKeyword(local.name)) return true;
    let ends = byRegister.get(local.register);
    if (ends === undefined) { ends = []; byRegister.set(local.register, ends); }
    while (ends.length && ends.at(-1)! <= local.startPc) ends.pop();
    if (ends.length && ends.at(-1)! < local.endPc) return true;
    ends.push(local.endPc);
  }
  return false;
}

function constant(value: LuauConstant | undefined): Known {
  switch (value?.kind) {
    case "nil": return null;
    case "boolean": case "number": case "string": return value.value;
    default: return unknown;
  }
}
const truthy = (value: Scalar): boolean => value !== null && value !== false;
const same = (left: Scalar, right: Scalar): boolean => Object.is(left, right);

function resultOf(insn: DecodedInstruction, facts: Facts, proto: Prototype): Known {
  const b: Known = facts.has(insn.b) ? facts.get(insn.b)! : unknown;
  const c: Known = facts.has(insn.c) ? facts.get(insn.c)! : unknown;
  switch (insn.opcode) {
    case Opcode.LOADNIL: return null;
    case Opcode.LOADB: return insn.b !== 0;
    case Opcode.LOADN: return insn.d;
    case Opcode.LOADK: case Opcode.LOADKX: return constant(proto.constants[insn.constantIndex!]);
    case Opcode.MOVE: return b;
    case Opcode.NOT: return b === unknown ? unknown : !truthy(b);
    case Opcode.MINUS: return typeof b === "number" ? -b : unknown;
    case Opcode.AND: return b === unknown ? unknown : truthy(b) ? c : b;
    case Opcode.OR: return b === unknown ? unknown : truthy(b) ? b : c;
    case Opcode.ADD: case Opcode.SUB: case Opcode.MUL:
      if (typeof b !== "number" || typeof c !== "number") return unknown;
      return insn.opcode === Opcode.ADD ? b + c : insn.opcode === Opcode.SUB ? b - c : b * c;
    default: return unknown;
  }
}

function branchOf(insn: DecodedInstruction, facts: Facts, proto: Prototype): boolean | undefined {
  if (!facts.has(insn.a)) return undefined;
  const a = facts.get(insn.a)!;
  switch (insn.opcode) {
    case Opcode.JUMPIF: return truthy(a);
    case Opcode.JUMPIFNOT: return !truthy(a);
    case Opcode.JUMPIFEQ: case Opcode.JUMPIFNOTEQ: {
      if (!facts.has(insn.aux!)) return undefined;
      const equal = a === facts.get(insn.aux!);
      return insn.opcode === Opcode.JUMPIFEQ ? equal : !equal;
    }
    case Opcode.JUMPIFLE: case Opcode.JUMPIFLT: case Opcode.JUMPIFNOTLE: case Opcode.JUMPIFNOTLT: {
      const b = facts.get(insn.aux!);
      // Numeric comparisons retain NaN's actual unordered result. Strings
      // deliberately stay dynamic: Luau compares their encoded bytes.
      if (typeof a !== "number" || typeof b !== "number") return undefined;
      switch (insn.opcode) {
        case Opcode.JUMPIFLE: return a <= b;
        case Opcode.JUMPIFLT: return a < b;
        case Opcode.JUMPIFNOTLE: return !(a <= b);
        default: return !(a < b);
      }
    }
    case Opcode.JUMPXEQKNIL: case Opcode.JUMPXEQKB: case Opcode.JUMPXEQKN: case Opcode.JUMPXEQKS: {
      const b = insn.opcode === Opcode.JUMPXEQKNIL ? null : insn.opcode === Opcode.JUMPXEQKB
        ? (insn.aux! & 1) !== 0 : constant(proto.constants[insn.constantIndex!]);
      if (b === unknown) return undefined;
      const equal = a === b;
      return (insn.aux! & 0x80000000) !== 0 ? !equal : equal;
    }
    default: return undefined;
  }
}

function transfer(insn: DecodedInstruction, facts: Facts, proto: Prototype, captured: ReadonlySet<number>): void {
  const result = resultOf(insn, facts, proto);
  // Operations not proved primitive/inert can invoke a closure (including a
  // metamethod) that writes an open REF capture. Never propagate through it.
  const inert = result !== unknown || isInert(insn.opcode) ||
    (insn.opcode === Opcode.AND || insn.opcode === Opcode.OR || insn.opcode === Opcode.NOT);
  if (!inert) for (const register of captured) facts.delete(register);
  if (insn.call || (insn.opcode === Opcode.GETVARARGS && insn.b === 0)) {
    for (const register of facts.keys()) if (register >= insn.a) facts.delete(register);
  }
  for (const register of insn.defs) facts.delete(register);
  if (result !== unknown) facts.set(insn.a, result);
}

function isInert(opcode: Opcode): boolean {
  return opcode === Opcode.NOP || opcode === Opcode.COVERAGE || opcode === Opcode.PREPVARARGS ||
    opcode === Opcode.LOADNIL || opcode === Opcode.LOADB || opcode === Opcode.LOADN ||
    opcode === Opcode.LOADK || opcode === Opcode.LOADKX || opcode === Opcode.MOVE ||
    opcode === Opcode.JUMP || opcode === Opcode.JUMPX || opcode === Opcode.JUMPBACK ||
    opcode === Opcode.JUMPIF || opcode === Opcode.JUMPIFNOT || opcode === Opcode.RETURN ||
    opcode === Opcode.CAPTURE || opcode === Opcode.CLOSEUPVALS || isFastCall(opcode);
}

function unconditional(insn: DecodedInstruction): boolean {
  return insn.opcode === Opcode.JUMP || insn.opcode === Opcode.JUMPX || insn.opcode === Opcode.JUMPBACK ||
    insn.opcode === Opcode.FORGPREP || insn.opcode === Opcode.FORGPREP_INEXT || insn.opcode === Opcode.FORGPREP_NEXT ||
    (insn.opcode === Opcode.LOADB && insn.c !== 0);
}

function successors(insn: DecodedInstruction, next: number | undefined, decision?: boolean): number[] {
  if (insn.opcode === Opcode.RETURN) return [];
  if (insn.jumpTarget !== undefined && !isFastCall(insn.opcode)) {
    if (unconditional(insn) || decision === true) return [insn.jumpTarget];
    if (decision === false) return next === undefined ? [] : [next];
    return next === undefined ? [insn.jumpTarget] : [next, insn.jumpTarget];
  }
  return next === undefined ? [] : [next];
}

// An executable-edge constant propagation. Incoming states only lose facts as
// additional predecessors become executable; unknown branches retain both arms.
function constantsAt(proto: Prototype, retain?: ReadonlySet<number>): Map<number, Facts> {
  const insns = proto.instructions, byPc = new Map(insns.map((insn, index) => [insn.pc, index]));
  // An unreachable numeric step can still carry a preparation's structural
  // exit through a locally constant guard. Analyze those marker paths with
  // no incoming facts as well. Extra unknown entries can only lose proofs;
  // actual reachability is still computed from the real function entry.
  const entries = [...new Set([insns[0]!.pc, ...insns.filter(insn => insn.opcode === Opcode.FORNLOOP).map(insn => insn.pc)])];
  const incoming = new Map<number, Facts>(entries.map(pc => [pc, new Map()]));
  const captured = new Set(insns.filter(insn => insn.capture?.type === CaptureType.REF).map(insn => insn.capture!.source));
  const work = [...entries], queued = new Set(work);
  let cursor = 0;
  // A bounded optimization may decline without changing reconstruction.
  let budget = Math.max(10000, insns.length * 256);
  while (cursor < work.length && --budget >= 0) {
    const pc = work[cursor++]!; queued.delete(pc);
    const index = byPc.get(pc)!;
    const insn = insns[index]!, state = new Map(incoming.get(pc)!);
    const decision = retain?.has(pc) ? undefined : branchOf(insn, state, proto);
    transfer(insn, state, proto, captured);
    for (const target of successors(insn, insns[index + 1]?.pc, decision)) {
      if (!byPc.has(target)) continue;
      const previous = incoming.get(target);
      let changed = previous === undefined;
      if (previous === undefined) incoming.set(target, new Map(state));
      else for (const [register, value] of previous) {
        if (!state.has(register) || !same(value, state.get(register)!)) { previous.delete(register); changed = true; }
      }
      if (changed && !queued.has(target)) { work.push(target); queued.add(target); }
    }
  }
  return budget < 0 ? new Map() : incoming;
}

/** A top-bounded result tail cannot read older scalars above its base.
 * This is a register-liveness fact, not a producer identity: two complete
 * packs from different paths may have the same proved base. A write into
 * the tail, or any path without that base, still makes the fact unknown. */
function openTailsAt(insns: DecodedInstruction[]): Map<number, number> {
  type Tail = { base: number };
  const byPc = new Map(insns.map((insn, index) => [insn.pc, index]));
  const incoming = new Map<number, Tail | undefined>([[insns[0]!.pc, undefined]]);
  const transparent = new Set([Opcode.NOP, Opcode.COVERAGE, Opcode.MOVE, Opcode.LOADNIL, Opcode.LOADB,
    Opcode.LOADN, Opcode.LOADK, Opcode.LOADKX, Opcode.GETUPVAL, Opcode.GETIMPORT, Opcode.GETGLOBAL,
    Opcode.JUMP, Opcode.JUMPX, Opcode.JUMPIF, Opcode.JUMPIFNOT]);
  const work = [insns[0]!.pc], queued = new Set(work);
  let cursor = 0, budget = Math.max(10000, insns.length * 256);
  while (cursor < work.length && --budget >= 0) {
    const pc = work[cursor++]!; queued.delete(pc);
    const index = byPc.get(pc)!, insn = insns[index]!;
    let tail = incoming.get(pc);
    if (insn.call?.resultCount === "multret" || (insn.opcode === Opcode.GETVARARGS && insn.b === 0)) {
      tail = { base: insn.a };
    } else if (!tail || (!transparent.has(insn.opcode) && !isFastCall(insn.opcode)) ||
        insn.defs.some(register => register >= tail!.base)) tail = undefined;
    for (const target of successors(insn, insns[index + 1]?.pc)) {
      if (!byPc.has(target)) continue;
      const known = incoming.has(target), previous = incoming.get(target);
      const merged = !known ? tail : previous && tail && previous.base === tail.base ? previous : undefined;
      if (!known || merged !== previous) {
        incoming.set(target, merged);
        if (!queued.has(target)) { work.push(target); queued.add(target); }
      }
    }
  }
  return budget < 0 ? new Map() : new Map([...incoming].flatMap(([pc, tail]) => tail ? [[pc, tail.base]] : []));
}

/** Remove only dead register computations proved free of heap/frame effects.
 * Open argument/result windows participate in liveness, as do REF captures.
 */
function deadResults(proto: Prototype, insns: DecodedInstruction[], facts: Map<number, Facts>): Set<number> {
  const byPc = new Map(insns.map((insn, index) => [insn.pc, index]));
  const openTails = openTailsAt(insns);
  const captured = new Set(insns.filter(insn => insn.capture?.type === CaptureType.REF).map(insn => insn.capture!.source));
  const pure = insns.map(insn => insn.defs.length === 1 && !captured.has(insn.a) && insn.jumpTarget === undefined &&
    (resultOf(insn, facts.get(insn.pc) ?? new Map(), proto) !== unknown ||
      insn.opcode === Opcode.MOVE || insn.opcode === Opcode.NOT || insn.opcode === Opcode.AND || insn.opcode === Opcode.OR));
  const edges = insns.map((insn, index) => successors(insn, insns[index + 1]?.pc)
    .map(pc => byPc.get(pc)).filter((id): id is number => id !== undefined));
  const predecessors = insns.map(() => [] as number[]);
  edges.forEach((targets, id) => targets.forEach(target => predecessors[target]!.push(id)));
  const live = insns.map(() => new Set<number>()), work = insns.map((_, id) => id).reverse(), queued = new Set(work);
  const dead = new Set<number>();
  let cursor = 0, budget = Math.max(10000, insns.length * 256);
  while (cursor < work.length && --budget >= 0) {
    const id = work[cursor++]!; queued.delete(id);
    const insn = insns[id]!, out = new Set<number>();
    for (const target of edges[id]!) for (const register of live[target]!) out.add(register);
    if (pure[id] && !out.has(insn.a)) dead.add(insn.pc);
    else {
      dead.delete(insn.pc);
      // A fixed call definitely writes only its requested result slots. An
      // open pack may be empty: its abstract base definition does not prove
      // that any particular prior scalar register has been overwritten.
      const openResults = insn.call?.resultCount === "multret" || (insn.opcode === Opcode.GETVARARGS && insn.b === 0);
      if (!openResults) for (const register of insn.defs) out.delete(register);
      for (const register of insn.uses) out.add(register);
      const start = insn.call?.argumentCount === "multret" ? insn.a :
        insn.opcode === Opcode.RETURN && insn.b === 0 ? insn.a :
        insn.opcode === Opcode.SETLIST && insn.c === 0 ? insn.b : undefined;
      if (start !== undefined) {
        const tail = openTails.get(insn.pc);
        const end = tail !== undefined && tail >= start ? tail + 1 : proto.maxStackSize;
        for (let register = start; register < end; register++) out.add(register);
      }
    }
    if (out.size !== live[id]!.size || [...out].some(register => !live[id]!.has(register))) {
      live[id] = out;
      for (const previous of predecessors[id]!) if (!queued.has(previous)) { work.push(previous); queued.add(previous); }
    }
  }
  return budget < 0 ? new Set() : dead;
}

/** A physically emitted literal-true guard may have a full dormant
 * alternate. Keep it only when both original structured intervals can
 * enter through this exact native test and can leave only via their
 * normal shared continuation (or a physical fixed RETURN). */
function retainNativeLiteralAlternates(proto:Prototype,prototypes:readonly Prototype[],facts:Map<number,Facts>,keep:Set<number>,keepCompound=false):void{
  const ops=proto.instructions,at=new Map(ops.map((op,i)=>[op.pc,i])),incoming=new Map<number,number[]>();
  if(ops.length>20_000||!proto.lineInfo||proto.feedback.length)return;
  for(let i=0;i<ops.length;i++){
    const o=ops[i]!;
    for(const next of successors(o,ops[i+1]?.pc)){
      const list=incoming.get(next)??[];list.push(o.pc);incoming.set(next,list);
    }
  }
  const refs=new Set(ops.flatMap(op=>op.capture?.type===CaptureType.REF?[op.capture.source]:[]));
  const refBefore=new Map<string,boolean>();
  function reachesOpenReference(pc:number,reg:number):boolean{
    if(!refs.has(reg))return false;
    const key=pc+":"+reg,memo=refBefore.get(key);
    if(memo!==undefined)return memo;
    const seen=new Set<number>(),todo=[...incoming.get(pc)??[]];
    let unsafe=false;
    while(todo.length){
      const n=todo.pop()!;
      if(seen.has(n))continue;
      seen.add(n);
      const op=ops[at.get(n)??-1];
      if(!op||seen.size>2048||op.capture?.type===CaptureType.REF&&op.capture.source===reg){
        unsafe=true;break;
      }
      // Closing at or below the lane establishes a fresh VM cell on
      // this path. Later unrelated register reuse cannot reach the guard.
      if(op.opcode!==Opcode.CLOSEUPVALS||op.a>reg)todo.push(...incoming.get(n)??[]);
    }
    refBefore.set(key,unsafe);return unsafe;
  }
  // Track possibly open VM top, not a common base. A preserving guard
  // must never move an opposing path's pack into the shared continuation.
  const mayOpen=new Map<number,boolean>([[ops[0]!.pc,false]]),pending=[ops[0]!.pc];
  const openOut=new Set<number>();
  for(let q=0;q<pending.length;q++){
    const pc=pending[q]!,i=at.get(pc);
    if(i===undefined)continue;
    const op=ops[i]!,before=mayOpen.get(pc)===true;
    const after=op.call?op.call.resultCount==="multret":op.opcode===Opcode.GETVARARGS?op.b===0:
      op.opcode===Opcode.SETLIST&&op.c===0?false:before;
    if(after)openOut.add(pc);
    for(const next of successors(op,ops[i+1]?.pc)){
      const prior=mayOpen.get(next);
      if(prior===undefined||after&&!prior){mayOpen.set(next,after);pending.push(next);}
    }
  }
  const scalarOps=new Set([Opcode.LOADNIL,Opcode.LOADB,Opcode.LOADN,Opcode.LOADK,Opcode.LOADKX,
    Opcode.MOVE,Opcode.NOT,Opcode.MINUS,Opcode.ADD,Opcode.SUB,Opcode.MUL]);
  function scalarPrelude(test:DecodedInstruction,index:number,line:number):number|undefined{
    // A known test copied from earlier state is not evidence for a source
    // statement here. Walk independently from each test operand back to
    // its exact same-line closed scalar computation.
    if(!proto.locals.length||!test.uses.length||test.uses.length>2)return;
    const need=new Set(test.uses),seen=new Set<number>();
    let first=index;
    for(let k=index-1;k>=0&&index-k<=16&&need.size;k--){
      const op=ops[k]!,state=facts.get(op.pc);
      if(lineAt(proto,op.pc)!==line||op.jumpTarget!==undefined||!scalarOps.has(op.opcode)||
         op.defs.length!==1||!state||resultOf(op,state,proto)===unknown)return;
      if(!need.delete(op.a))return;
      for(const r of op.uses)need.add(r);
      seen.add(op.a);first=k;
    }
    if(need.size||first===index)return;
    for(let j=first+1;j<=index;j++)
      if(incoming.get(ops[j]!.pc)?.some(pc=>pc!==ops[j-1]!.pc))return;
    if(proto.locals.some(l=>seen.has(l.register)&&l.startPc<=test.pc&&l.endPc>ops[first]!.pc))return;
    return Math.min(...seen);
  }
  /** The operand setup of a source guard may be a same-line short-
   * circuit expression. Prove its result from an empty register state,
   * not from a value left by an enclosing branch or loop. */
  function scalarDag(test:DecodedInstruction,last:number,line:number,expected:boolean):number|undefined{
    if(!test.uses.length||test.uses.length>2)return;
    let first=last;
    while(first>0&&lineAt(proto,ops[first-1]!.pc)===line){
      if(last-first===24)return;
      first--;
    }
    if(first===last||!ops.slice(first,last).some(op=>op.jumpTarget!==undefined))return;
    const lower=ops[first]!.pc;
    const defs=new Set<number>(), emptyRefs=new Set<number>();
    for(let j=first;j<=last;j++){
      const op=ops[j]!;
      if(j>first&&incoming.get(op.pc)?.some(pc=>pc<lower||pc>=op.pc))return;
      if(j===last)break;
      // Forward in-packet control only: no VM interrupt, close, hidden
      // pack lane, writes outside the packet, or native helper call.
      if(successors(op,ops[j+1]?.pc).some(pc=>pc<=op.pc||pc>test.pc||!at.has(pc)))return;
      if(op.jumpTarget!==undefined){
        if(![Opcode.JUMP,Opcode.JUMPIF,Opcode.JUMPIFNOT,Opcode.JUMPIFEQ,Opcode.JUMPIFNOTEQ,
          Opcode.JUMPIFLE,Opcode.JUMPIFLT,Opcode.JUMPIFNOTLE,Opcode.JUMPIFNOTLT,Opcode.LOADB].includes(op.opcode))return;
      }else if(!scalarOps.has(op.opcode)&&op.opcode!==Opcode.DIV)return;
      if(op.defs.length>1)return;
      for(const r of op.defs)defs.add(r);
    }
    if(!defs.size||proto.locals.some(l=>defs.has(l.register)&&l.startPc<=test.pc&&l.endPc>lower))return;
    // Register numbers can have earlier unrelated owners. Walk incoming raw
    // edges backward for the few shadowed slots, cutting a path only at
    // a physically witnessed close of that cell.
    const refSlots=new Set(ops.flatMap(op=>op.capture?.type===CaptureType.REF?[op.capture.source]:[]));
    for(const reg of defs){
      if(!refSlots.has(reg))continue;
      const todo=[...incoming.get(lower)??[]], seen=new Set<number>();
      while(todo.length){
        const pc=todo.pop()!;
        if(seen.has(pc))continue;
        seen.add(pc);if(seen.size>2048)return;
        const op=ops[at.get(pc)??-1];
        if(!op||op.capture?.type===CaptureType.REF&&op.capture.source===reg)return;
        if(op.opcode!==Opcode.CLOSEUPVALS||op.a>reg)todo.push(...incoming.get(pc)??[]);
      }
    }
    if(!proto.locals.length){
      // With stripped binding evidence, every packet register must be
      // dead after the guard in both arms until its next physical write.
      // Treat any unknown-top consumer as reading its full input lane.
      for(const reg of defs){
        const todo=successors(test,ops[last+1]?.pc), seen=new Set<number>();
        while(todo.length){
          const pc=todo.pop()!;
          if(seen.has(pc))continue;
          seen.add(pc);if(seen.size>512)return;
          const index=at.get(pc),op=index===undefined?undefined:ops[index];
          if(!op||index===undefined)return;
          const consumesOpen=op.call?.argumentCount==="multret"||
            op.opcode===Opcode.RETURN&&op.b===0||op.opcode===Opcode.SETLIST&&op.c===0;
          const base=op.opcode===Opcode.SETLIST?op.b:op.a;
          if(op.uses.includes(reg)||op.capture?.type!==CaptureType.UPVAL&&op.capture?.source===reg||
             consumesOpen&&reg>=base)return;
          if(!op.defs.includes(reg))todo.push(...successors(op,ops[index+1]?.pc));
        }
      }
    }
    const pure=new Map<number,Scalar>();
    let j=first;
    for(let budget=last-first+1;budget>0;budget--){
      const op=ops[j]!;
      if(j===last)return branchOf(test,pure,proto)===expected?Math.min(...defs):undefined;
      if(op.uses.some(r=>!pure.has(r)))return;
      const decision=branchOf(op,pure,proto);
      if(op.jumpTarget!==undefined&&!unconditional(op)&&decision===undefined)return;
      if(op.opcode===Opcode.DIV){
        const b=pure.get(op.b),c=pure.get(op.c);
        if(typeof b!=="number"||typeof c!=="number")return;
        pure.set(op.a,b/c);
      }else{
        if(op.defs.length&&resultOf(op,pure,proto)===unknown)return;
        transfer(op,pure,proto,emptyRefs);
      }
      const to=successors(op,ops[j+1]?.pc,decision)[0];
      if(to===undefined)return;
      const k=at.get(to);
      if(k===undefined||k<=j||k>last)return;
      j=k;
    }
    return;
  }
  // On a certified never-executed arm, a read-only capture of an outer
  // stack cell is evidence for the original lexical source, not an
  // active write to that cell. A child can forward the cell to another
  // function: prove the entire capture chain before widening the CFG.
  type CaptureOwner={child:Prototype;slot:number};
  const captureCache=new Map<Prototype,Map<number,CaptureOwner>>();
  function captureOwners(owner:Prototype):Map<number,CaptureOwner>{
    if(captureCache.has(owner))return captureCache.get(owner)!;
    const result=new Map<number,CaptureOwner>();
    captureCache.set(owner,result);
    const code=owner.instructions;
    if(code.length>20_000)return result;
    for(let n=0;n<code.length;n++){
      const create=code[n]!,constant=owner.constants[create.d];
      const id=create.opcode===Opcode.NEWCLOSURE?owner.childProtoIds[create.d]:
        create.opcode===Opcode.DUPCLOSURE&&constant?.kind==="closure"?constant.protoId:undefined;
      const child=id===undefined?undefined:prototypes[id];
      if(!child||!child.numUpvalues)continue;
      const records=code.slice(n+1,n+1+child.numUpvalues);
      if(records.length!==child.numUpvalues||records.some(insn=>insn.opcode!==Opcode.CAPTURE||!insn.capture))continue;
      for(const [slot,cap] of records.entries())result.set(cap.pc,{child,slot});
      n+=records.length;
    }
    return result;
  }
  const readCache=new Map<string,boolean>();
  function readOnly(owner:Prototype,slot:number,depth:number):boolean{
    if(depth>16||owner.instructions.length>20_000||slot<0||slot>=owner.numUpvalues)return false;
    const key=owner.id+":"+slot, prior=readCache.get(key);
    if(prior!==undefined)return prior;
    if(readCache.size>=512)return false;
    readCache.set(key,false); // cycles or malformed forwarders are not proved
    for(const op of owner.instructions){
      if(op.opcode===Opcode.SETUPVAL&&op.b===slot)return false;
      if(op.capture?.type!==CaptureType.UPVAL||op.capture.source!==slot)continue;
      const nested=captureOwners(owner).get(op.pc);
      if(!nested||!readOnly(nested.child,nested.slot,depth+1))return false;
    }
    readCache.set(key,true);
    return true;
  }
  for(let i=1;i+3<ops.length&&keep.size<96;i++){
    const prev=ops[i-1]!,test=ops[i]!;
    if(keep.has(test.pc))continue;
    const alt=at.get(test.jumpTarget??-1),line=lineAt(proto,test.pc);
    const decision=branchOf(test,facts.get(test.pc)??new Map(),proto);
    if(decision===undefined||!line||mayOpen.get(test.pc)!==false||
       alt===undefined||alt<=i+1||(lineAt(proto,ops[alt]!.pc)??0)<=line)continue;
    const nextLine=lineAt(proto,ops[i+1]!.pc)??0, compound=nextLine===line;
    if(compound?(!keepCompound||!decision||!proto.locals.length):nextLine<=line)continue;
    const literal=prev.opcode===Opcode.LOADB&&prev.c===0&&
      (test.opcode===Opcode.JUMPIFNOT||test.opcode===Opcode.JUMPIF)&&test.a===prev.a&&
      lineAt(proto,prev.pc)===line&&!incoming.get(test.pc)?.some(pc=>pc!==prev.pc);
    const scratch=literal?prev.a:scalarPrelude(test,i,line)??scalarDag(test,i,line,decision);
    if(scratch===undefined)continue;
    if(compound){
      // An early predicate with a constant true jump may short-circuit
      // a longer source condition. Keep only same-line, single-entry
      // packets whose last comparison has the identical false route.
      // No unknown-top transfer or write to a live lexical cell occurs
      // in the condition, including an earlier surviving REF capture.
      let body=i+1;
      while(body<alt&&body-i<=24&&lineAt(proto,ops[body]!.pc)===line)body++;
      const last=ops[body-1]!,entry=ops[i+1]!.pc,bodyPc=ops[body]?.pc;
      if(body>=alt||body-i>24||bodyPc===undefined||
         (lineAt(proto,bodyPc)??0)<=line||last.jumpTarget!==test.jumpTarget||
         unconditional(last)||last.opcode===Opcode.LOADB||last.call)continue;
      const own=ops.slice(i+1,body).every((op,k)=>{
        if(incoming.get(op.pc)?.some(pc=>pc!==test.pc&&(pc<entry||pc>=op.pc))||
           op.defs.some(r=>r<scratch||reachesOpenReference(entry,r)||proto.locals.some(l=>l.register===r&&l.startPc<=op.pc&&l.endPc>op.pc))||
           op.capture||op.opcode===Opcode.CLOSEUPVALS||op.opcode===Opcode.SETUPVAL||op.opcode===Opcode.SETGLOBAL||
           op.opcode===Opcode.SETLIST||op.opcode===Opcode.COVERAGE||op.opcode===Opcode.RETURN||
           op.opcode===Opcode.JUMPX||op.call?.argumentCount==="multret"||op.call?.resultCount==="multret"||
           op.opcode===Opcode.GETVARARGS&&op.b===0)return false;
        return successors(op,ops[i+2+k]?.pc).every(pc=>
          pc===test.jumpTarget||pc>op.pc&&pc<=bodyPc);
      });
      if(!own)continue;
    }
    const skip=ops[alt-1]!;
    const explicit=skip.opcode===Opcode.JUMP||skip.opcode===Opcode.JUMPX;
    const candidate=explicit?at.get(skip.jumpTarget??-1):undefined;
    const split=candidate!==undefined&&candidate>alt;
    // With no lexical alternate, falling through to the raw branch
    // target is the shared continuation. A backward/nonlocal terminal
    // transfer isn't a substitute for a witnessed source endpoint.
    if(explicit&&!split)continue;
    const end=split?candidate:alt;
    if(end-i>900||split&&(end<=alt+1||(lineAt(proto,ops[end]!.pc)??0)<=(lineAt(proto,ops[alt]!.pc)??0)))continue;
    const left=ops[i+1]!.pc,right=ops[alt]!.pc,exit=ops[end]!.pc;
    let closed=true;
    for(let j=i+1;j<end;j++){
      const op=ops[j]!,first=j<alt?left:right,last=j<alt?right:exit,max=ops[j+1]?.pc;
      const source=lineAt(proto,op.pc);
      if(!source||source<line||incoming.get(op.pc)?.some(pc=>pc!==test.pc&&(pc<first||pc>=last))||
         successors(op,max).some(pc=>pc===exit?openOut.has(op.pc):pc<first||pc>=last)||
         op.opcode===Opcode.RETURN&&op.b===0||
         op.opcode===Opcode.CLOSEUPVALS&&op.a<scratch){
        closed=false;break;
      }
      if(op.capture?.type===CaptureType.REF&&op.capture.source<scratch){
        const dormant=split?(j<alt)===decision:decision;
        const owned=dormant?captureOwners(proto).get(op.pc):undefined;
        if(!owned||!readOnly(owned.child,owned.slot,0)){closed=false;break;}
      }
    }
    if(closed)keep.add(test.pc);
  }
}
/** Keep a compiler-emitted source decision only in a distinct-line,
 * forward single-entry region whose arms converge normally. No loop entry,
 * capture, allocation, field mutation or open VM top may participate. */
function sourceGuards(proto:Prototype, facts:ReadonlyMap<number,Facts>, retained:Set<number>):void {
  const ops=proto.instructions;
  if(ops.length>20_000)return;
  const idx=new Map(ops.map((op,i)=>[op.pc,i]));
  const incoming=new Map<number,number[]>();
  const loopIntervals:Array<[number,number]>=[];
  let hasOpenList=false;
  for(const [i,op] of ops.entries()){
    for(const to of successors(op,ops[i+1]?.pc)){
      const parents=incoming.get(to)??[];
      parents.push(op.pc);
      incoming.set(to,parents);
      if(to<=op.pc){if(loopIntervals.length>=64)return;loopIntervals.push([to,op.pc]);}
    }
    // If a table constructor stretches across a decision, keep the
    // existing lowering; field insertion order may itself be observable.
    if(op.opcode===Opcode.SETLIST&&op.c===0)hasOpenList=true;
  }
  // A physically emitted false statement guard is stronger evidence than
  // value propagation. Its entire empty-runtime arm can survive only if
  // every native entry and exit stays in the same witnessed source region.
  for(const [i,guard] of ops.entries()){
    if(retained.size>=24)break;
    if((guard.opcode!==Opcode.JUMPIFNOT&&guard.opcode!==Opcode.JUMPIF)||i<1||guard.jumpTarget===undefined)continue;
    const previous=ops[i-1]!,alternate=idx.get(guard.jumpTarget),line=lineAt(proto,guard.pc);
    if(previous.opcode!==Opcode.LOADB||previous.c!==0||previous.a!==guard.a||
       Boolean(previous.b)!==(guard.opcode===Opcode.JUMPIF)||
       previous.pc+previous.width!==guard.pc||!line||lineAt(proto,previous.pc)!==line||
       alternate===undefined||alternate<=i+1||alternate-i>128||(lineAt(proto,ops[alternate]!.pc)??0)<=line||
       incoming.get(guard.pc)?.some(pc=>pc!==previous.pc)||
       loopIntervals.some(([a,b])=>guard.pc>=a&&guard.pc<=b))continue;
    let last=alternate;
    const skip=ops[alternate-1]!;
    if((skip.opcode===Opcode.JUMP||skip.opcode===Opcode.JUMPX)&&skip.jumpTarget!==undefined&&skip.jumpTarget>guard.jumpTarget){
      const join=idx.get(skip.jumpTarget);
      if(join===undefined||join-alternate>48||join-i>128||
         (lineAt(proto,ops[join]!.pc)??0)<=(lineAt(proto,ops[alternate]!.pc)??0))continue;
      last=join;
    }
    const begin=ops[i+1]!.pc,end=ops[last]!.pc;
    let inside=false,valid=true;
    for(let j=i+1;j<last;j++){
      const op=ops[j]!,localLine=lineAt(proto,op.pc);
      if(!localLine||localLine<line||incoming.get(op.pc)?.some(pc=>pc!==guard.pc&&(pc<begin||pc>=end))||
         op.jumpTarget!==undefined&&(op.jumpTarget<begin||op.jumpTarget>end||
           last!==alternate&&op!==skip&&(j<alternate?op.jumpTarget>guard.jumpTarget:op.jumpTarget<guard.jumpTarget))||
         op.opcode===Opcode.SETGLOBAL||op.opcode===Opcode.SETUPVAL||op.opcode===Opcode.CAPTURE||
         op.opcode===Opcode.NEWCLOSURE||op.opcode===Opcode.DUPCLOSURE||
         op.opcode===Opcode.CLOSEUPVALS||op.opcode===Opcode.SETLIST&&op.c===0){
        valid=false;break;
      }
      inside||=localLine>line;
    }
    if(valid&&inside)retained.add(guard.pc);
  }
  if(hasOpenList)return;
  const closed=new Set([Opcode.MOVE,Opcode.LOADNIL,Opcode.LOADB,Opcode.LOADN,Opcode.LOADK,Opcode.LOADKX,
    Opcode.GETUPVAL,Opcode.GETIMPORT,Opcode.GETGLOBAL,Opcode.NOT]);
  for(const [i,guard] of ops.entries()){
    if(retained.size>=64)break;
    const target=guard.jumpTarget===undefined?undefined:idx.get(guard.jumpTarget);
    if(target===undefined||target<i+2||target-i>48||guard.jumpTarget!<=guard.pc||
       branchOf(guard,facts.get(guard.pc)??new Map(),proto)===undefined||
       loopIntervals.some(([a,b])=>guard.pc>=a&&guard.pc<=b))continue;
    const next=ops[i+1], firstElse=ops[target], lastThen=ops[target-1];
    const line=lineAt(proto,guard.pc), inner=next&&lineAt(proto,next.pc);
    if(!line||!inner||inner<=line||!firstElse||!lastThen)continue;
    let finish=target;
    if(lastThen.opcode===Opcode.JUMP&&lastThen.jumpTarget!==undefined){
      const end=idx.get(lastThen.jumpTarget);
      if(end===undefined||end<=target||end-i>48||(lineAt(proto,firstElse.pc)??0)<=line)continue;
      finish=end;
    }
    const legal=ops.slice(i+1,finish).every((op,k)=>{
      const pos=i+1+k, pred=ops[pos-1]!;
      if(incoming.get(op.pc)?.some(pc=>pc!==pred.pc&&!(pos===target&&pc===guard.pc)))return false;
      if(op===lastThen&&finish!==target)return op.opcode===Opcode.JUMP;
      if(op.jumpTarget!==undefined)return false;
      return (op.call!==undefined&&op.call.argumentCount!=="multret"&&op.call.resultCount!=="multret")||
        closed.has(op.opcode);
    });
    if(!legal||loopIntervals.some(([a,b])=>a<ops[finish]!.pc&&b>guard.pc))continue;
    retained.add(guard.pc);
  }
}

interface NativeDeclaredValueGuard {register:number;joinPc:number}
const nativeDeclaredValueGuards=new WeakMap<Prototype,Map<number,NativeDeclaredValueGuard>>();
export function nativeDeclaredValueGuard(prototype:Prototype,guardPc:number):NativeDeclaredValueGuard|undefined{
  return nativeDeclaredValueGuards.get(normalizationSource(prototype))?.get(guardPc);
}

/** Keep the actual source-level lazy value in a physically witnessed
 * O0 packet. The conditional tests its own single result register and
 * may skip a closed, same-line right-operand calculation. Do not make a
 * new source expression from folded-through or unrelated locals. */
function retainNativeLazyValueGuards(proto:Prototype,facts:Map<number,Facts>,keep:Set<number>,sourceValues:Set<number>):void{
  const ops=proto.instructions;
  if(!proto.lineInfo||proto.feedback.length||ops.length>18_000)return;
  const idx=new Map(ops.map((op,i)=>[op.pc,i]));
  const pred=new Map<number,number[]>();
  const refs=new Set<number>(),constructor=new Map<number,number>();
  const protectedStarts=new Int32Array(ops.length+1);
  for(const [i,op] of ops.entries()){
    // An open SETLIST demands the table's original VM top in the same
    // constructor. New decisions inside that interval can cause a field
    // allocation to materialize separately before the open tail.
    if(op.opcode===Opcode.SETLIST&&op.c===0){
      const begin=constructor.get(op.a);
      if(begin===undefined)return;
      protectedStarts[begin]!++;protectedStarts[i+1]!--;
    }
    for(const reg of op.defs)constructor.delete(reg);
    if(op.opcode===Opcode.NEWTABLE||op.opcode===Opcode.DUPTABLE)constructor.set(op.a,i);
    if(op.capture?.type===CaptureType.REF)refs.add(op.capture.source);
    for(const pc of successors(op,ops[i+1]?.pc)){
      const old=pred.get(pc)??[];old.push(op.pc);pred.set(pc,old);
    }
  }
  const protectedPc=new Uint8Array(ops.length);
  for(let i=0,active=0;i<ops.length;i++){active+=protectedStarts[i]!;protectedPc[i]=active>0?1:0;}
  const scalar=new Set([Opcode.LOADB,Opcode.LOADNIL,Opcode.LOADN,Opcode.LOADK,Opcode.LOADKX,Opcode.MOVE,
    Opcode.NOT,Opcode.MINUS,Opcode.ADD,Opcode.SUB,Opcode.MUL,Opcode.DIV,Opcode.MOD,Opcode.POW,Opcode.IDIV,
    Opcode.AND,Opcode.OR,Opcode.CONCAT]);
  const control=new Set([Opcode.JUMP,Opcode.JUMPIF,Opcode.JUMPIFNOT,Opcode.JUMPIFEQ,Opcode.JUMPIFNOTEQ,
    Opcode.JUMPIFLE,Opcode.JUMPIFLT,Opcode.JUMPIFNOTLE,Opcode.JUMPIFNOTLT,
    Opcode.JUMPXEQKNIL,Opcode.JUMPXEQKB,Opcode.JUMPXEQKN,Opcode.JUMPXEQKS]);
  const readOps=new Set([Opcode.GETGLOBAL,Opcode.GETUPVAL,Opcode.GETTABLE,Opcode.GETTABLEKS,Opcode.GETTABLEN,Opcode.LENGTH]);
  function valueOp(op:DecodedInstruction,result:number):boolean {
    if(scalar.has(op.opcode)||control.has(op.opcode)||readOps.has(op.opcode))return true;
    return op.opcode===Opcode.CALL&&op.a>=result&&
      typeof op.call?.argumentCount==="number"&&op.call.argumentCount<=6&&op.call.resultCount===1;
  }
  function consumes(reg:number,end:number):boolean{
    const next=[end],seen=new Set<number>();
    while(next.length&&seen.size<48){
      const j=next.pop()!,op=ops[j]!;
      if(seen.has(j)||j<end||j>end+64)continue;
      seen.add(j);
      if(op.uses.includes(reg)){
        // A guarded callee occupies the physical CALL base rather than
        // a source value argument. The printer's separate boundary mode
        // owns this packet; do not turn it into a value selection.
        if(op.call&&op.a===reg)continue;
        return true;
      }
      if(op.defs.includes(reg)||op.call?.argumentCount==="multret"||op.opcode===Opcode.GETVARARGS&&op.b===0)continue;
      for(const dst of successors(op,ops[j+1]?.pc)){
        const k=idx.get(dst);
        if(k!==undefined&&k>j)next.push(k);
      }
    }
    return false;
  }
  const authored=(reg:number,index:number):boolean=>{
    const join=ops[index]!.pc;
    return proto.locals.some(l=>l.register===reg&&l.startPc===join&&l.endPc>join);
  };
  function keepAuthored(reg:number,join:number,first:number,guardPc:number){
    if(!authored(reg,join))return;
    const claims=nativeDeclaredValueGuards.get(proto)??new Map<number,NativeDeclaredValueGuard>();
    claims.set(guardPc,{register:reg,joinPc:ops[join]!.pc});
    nativeDeclaredValueGuards.set(proto,claims);
    for(let j=first;j<join;j++){
      const op=ops[j]!;
      if(op.defs.length)sourceValues.add(op.pc);
    }
  }
  // A physically present conditional expression has two independent
  // producers for one scratch result. Do not infer an alternative from
  // differing operands or from a shared external write.
  function diamond(test:DecodedInstruction,i:number,alt:number,line:number):boolean{
    const jump=ops[alt-1]!;
    if(jump.opcode!==Opcode.JUMP||jump.jumpTarget===undefined)return false;
    const join=idx.get(jump.jumpTarget);
    if(join===undefined||join<=alt||join-i>44||alt<=i+2||protectedPc.slice(i,join).some(Boolean))return false;
    const left=ops[alt-2]!,right=ops[join-1]!,result=left.defs[0];
    if(result===undefined||result<proto.numParams||refs.has(result)||left.defs.length!==1||right.defs.length!==1||
       right.defs[0]!==result||!valueOp(left,result)||!valueOp(right,result)||
       left.jumpTarget!==undefined||right.jumpTarget!==undefined||!consumes(result,join)&&!authored(result,join))return false;
    const start=ops[i+1]!.pc,mid=ops[alt]!.pc,end=ops[join]!.pc;
    const writes=new Set<number>();
    for(let j=i+1;j<join;j++){
      const op=ops[j]!,first=j<alt?start:mid,last=j<alt?mid:end;
      if(lineAt(proto,op.pc)!==line||pred.get(op.pc)?.some(pc=>pc!==test.pc&&(pc<first||pc>=last))||
         !valueOp(op,result)||op.defs.some(reg=>reg<result||refs.has(reg))||
         successors(op,ops[j+1]?.pc).some(pc=>pc<=op.pc||pc!==end&&(pc<first||pc>=last)))return false;
      for(const reg of op.defs)writes.add(reg);
    }
    // Result allocation begins at the join. An overlapping, existing
    // debug local is not a fresh conditional-value slot.
    if(proto.locals.some(local=>writes.has(local.register)&&local.startPc<=test.pc&&local.endPc>test.pc))return false;
    keepAuthored(result,join,i+1,test.pc);
    return true;
  }
  let added=0;
  for(let i=1;i+1<ops.length&&added<180;i++){
    const guard=ops[i]!,prior=ops[i-1]!;
    if(keep.has(guard.pc)||guard.opcode!==Opcode.JUMPIF&&guard.opcode!==Opcode.JUMPIFNOT||
       branchOf(guard,facts.get(guard.pc)??new Map(),proto)===undefined)continue;
    const end=idx.get(guard.jumpTarget??-1),line=lineAt(proto,guard.pc);
    if(end===undefined||end<=i+1||end-i>32||!line||lineAt(proto,ops[i+1]!.pc)!==line||
       protectedPc.slice(i-1,end).some(Boolean))continue;
    if(diamond(guard,i,end,line)){keep.add(guard.pc);added++;continue;}
    if(guard.a<proto.numParams||refs.has(guard.a)||prior.a!==guard.a||prior.defs.length!==1||
       !scalar.has(prior.opcode)||prior.jumpTarget!==undefined||pred.get(guard.pc)?.some(pc=>pc!==prior.pc)||
       lineAt(proto,prior.pc)!==line)continue;
    const result=guard.a,start=ops[i+1]!.pc,join=ops[end]!.pc;
    let valid=true, produced=false;
    const written=new Set<number>([result]);
    for(let j=i+1;j<end;j++){
      const op=ops[j]!;
      if(lineAt(proto,op.pc)!==line||pred.get(op.pc)?.some(pc=>pc!==guard.pc&&(pc<start||pc>=join))||
         !valueOp(op,result)||op.defs.some(reg=>reg<result||refs.has(reg))||
         successors(op,ops[j+1]?.pc).some(pc=>pc<=op.pc||pc>join)){
        valid=false;break;
      }
      for(const reg of op.defs)written.add(reg);
      produced||=op.defs.includes(result);
    }
    if(!valid||!produced||proto.locals.some(local=>written.has(local.register)&&local.startPc<=guard.pc&&local.endPc>prior.pc))continue;
    // The physical edge actually supplies a value to the continuation.
    // A pure skipped expression with no value dependency is not proof.
    if(!consumes(result,end)&&!authored(result,end))continue;
    keepAuthored(result,end,i-1,guard.pc);
    keep.add(guard.pc);added++;
  }
}

const nativeInlineGuards=new WeakMap<Prototype,Set<number>>();
export function nativeInlinePrimitiveGuard(prototype:Prototype,guardPc:number):boolean{
  return nativeInlineGuards.get(normalizationSource(prototype))?.has(guardPc)===true;
}

/** Preserve a physically bounded conditional write on one source line.
 * This is distinct from a fresh value phi: the witness is an already
 * live debug local and each arm either writes a primitive or keeps it.
 * Do not guess where an erased or effectful source statement belonged. */
function retainInlinePrimitiveGuards(proto:Prototype,facts:Map<number,Facts>,keep:Set<number>):void{
  const ops=proto.instructions;
  if(!proto.lineInfo||!proto.locals.length||proto.feedback.length||ops.length>18_000)return;
  const labels=new Map<number,number[]>(),refs=new Set<number>();
  for(let i=0;i<ops.length;i++){
    const op=ops[i]!;
    if(op.capture?.type===CaptureType.REF)refs.add(op.capture.source);
    for(const next of successors(op,ops[i+1]?.pc)){
      const entries=labels.get(next)??[];entries.push(op.pc);labels.set(next,entries);
    }
  }
  const branch=new Set([Opcode.JUMPIF,Opcode.JUMPIFNOT,Opcode.JUMPIFEQ,Opcode.JUMPIFNOTEQ,
    Opcode.JUMPXEQKNIL,Opcode.JUMPXEQKB,Opcode.JUMPXEQKN,Opcode.JUMPXEQKS]);
  const literal=new Set([Opcode.LOADN,Opcode.LOADNIL,Opcode.LOADB,Opcode.LOADK,Opcode.LOADKX]);
  let changed=0;
  for(let start=0;start+3<ops.length&&changed<96;){
    const line=lineAt(proto,ops[start]!.pc);
    let end=start+1;
    while(end<ops.length&&lineAt(proto,ops[end]!.pc)===line)end++;
    const left=start;start=end;
    if(!line||end>=ops.length||end-left<3||end-left>24)continue;
    const first=ops[left]!.pc,exit=ops[end]!.pc;
    const active=new Map<number,number>();
    for(const local of proto.locals)if(local.startPc<=first&&local.endPc>=exit)
      active.set(local.register,(active.get(local.register)??0)+1);
    const guards:number[]=[],written=new Set<number>();
    let known=false,valid=true;
    for(let j=left;j<end;j++){
      const op=ops[j]!;
      if(j>left&&labels.get(op.pc)?.some(source=>source<first||source>=exit)||
         successors(op,ops[j+1]?.pc).some(next=>next<=op.pc||next>exit)){
        valid=false;break;
      }
      if(branch.has(op.opcode)){
        guards.push(op.pc);
        known||=branchOf(op,facts.get(op.pc)??new Map(),proto)!==undefined;
        continue;
      }
      if(op.opcode===Opcode.JUMP&&op.jumpTarget===exit)continue;
      if(!literal.has(op.opcode)||op.defs.length!==1||refs.has(op.a)||op.jumpTarget!==undefined||
         resultOf(op,new Map(),proto)===unknown){valid=false;break;}
      if(active.has(op.a))written.add(op.a);
    }
    if(!valid||written.size!==1||guards.length===0||guards.length>8)continue;
    const result=[...written][0]!;
    if(active.get(result)!==1||proto.locals.some(l=>l.register===result&&l.startPc>first&&l.startPc<exit))continue;
    // Each data operation writes the same established declaration. No
    // good-looking extra local, constant or alias is needed for this proof.
    if(ops.slice(left,end).some(op=>op.defs.some(reg=>reg!==result)||op.uses.includes(result)))continue;
    const evidence=nativeInlineGuards.get(proto)??new Set<number>();
    evidence.add(guards[0]!);
    nativeInlineGuards.set(proto,evidence);
    changed++;
    if(known)for(const pc of guards)keep.add(pc);
  }
}

function normalizePrototype(proto: Prototype, prototypes: readonly Prototype[], allocationSuffixesOnly = false, retained?:Set<number>, retainValueGuards=false): Prototype {
  if (proto.instructions.length === 0) return proto;
  // The allocation pass is a factoring-only cleanup of the already
  // normalized graph. Do not use it as another round of constant/DCE proofs.
  let facts = allocationSuffixesOnly ? undefined : constantsAt(proto);
  const sourceValues=new Set<number>();
  if(facts?.size&&retained){
    sourceGuards(proto,facts,retained);
    if(retainValueGuards){
      retainNativeLazyValueGuards(proto,facts,retained,sourceValues);
      retainInlinePrimitiveGuards(proto,facts,retained);
    }
    retainNativeLiteralAlternates(proto,prototypes,facts,retained,retainValueGuards);
    if(retained.size){
      facts=constantsAt(proto,retained);
      // The first alternate may make a second physical guard visible
      // to the analysis. Run a bounded additional admission round.
      const prior=retained.size;
      retainNativeLiteralAlternates(proto,prototypes,facts,retained,retainValueGuards);
      if(retained.size!==prior)facts=constantsAt(proto,retained);
    }
  }
  if (facts?.size === 0) return proto;
  const original = proto.instructions;
  const rewritten = facts === undefined ? [...original] : original.map(insn => {
    const decision = branchOf(insn, facts.get(insn.pc) ?? new Map(), proto);
    if (decision !== undefined && !retained?.has(insn.pc)) {
      if (decision) return { ...insn, opcode: Opcode.JUMP, rawWord: encodeAd(Opcode.JUMP, 0, 0), width: 1, aux: undefined, uses: [], defs: [] };
      return { ...insn, opcode: Opcode.NOP, rawWord: 0, width: 1, aux: undefined, jumpTarget: undefined, uses: [], defs: [] };
    }
    if ((insn.opcode === Opcode.AND || insn.opcode === Opcode.OR) && insn.b === insn.c) {
      return { ...insn, opcode: Opcode.MOVE, rawWord: encodeAbc(Opcode.MOVE, insn.a, insn.b, 0) };
    }
    return insn;
  });
  const dead = facts === undefined ? new Set<number>() : deadResults(proto, rewritten, facts);
  for(const pc of sourceValues)dead.delete(pc);
  // Preserve an actual debug-proven non-nil declaration, not a reused
  // slot or synthetic initializer carrying an inlined callee's line.
  if(retained&&dead.size&&proto.locals.length&&proto.lineInfo){
    const initial=new Map(proto.locals.map(local=>[local.startPc+":"+local.register,local]));
    for(let j=0;j+1<original.length;j++){
      const op=original[j]!,next=original[j+1]!;
      if(!dead.has(op.pc)||next.pc!==op.pc+op.width||
         ![Opcode.LOADN,Opcode.LOADK,Opcode.LOADKX,Opcode.LOADB].includes(op.opcode))continue;
      const result=resultOf(op,new Map(),proto);
      if(result===unknown||result===null)continue;
      const local=initial.get(next.pc+":"+op.a),line=lineAt(proto,op.pc),nextLine=lineAt(proto,next.pc);
      if(!local||local.endPc<=next.pc||line===undefined||nextLine===undefined||
         nextLine<=line||line<proto.lineDefined)continue;
      if(proto.locals.some(other=>other!==local&&other.register===op.a&&other.startPc<=op.pc&&
          other.endPc>op.pc))continue;
      dead.delete(op.pc);
    }
    // Keep an exact authored initializer, including its physically
    // present scalar computation, only when the source local begins at
    // the next raw instruction. Being inferred dead is not itself proof
    // that an authored source declaration should disappear.
    const arithmetic=new Set([Opcode.MINUS,Opcode.NOT,Opcode.ADD,Opcode.SUB,Opcode.MUL]);
    const leaf=new Set([Opcode.LOADN,Opcode.LOADK,Opcode.LOADKX,Opcode.LOADB,Opcode.LOADNIL]);
    const labels=new Set(original.flatMap(i=>i.jumpTarget===undefined?[]:[i.jumpTarget]));
    const capturedPcs=new Map<number,number[]>(),localsByReg=new Map<number,typeof proto.locals>();
    for(const op of original)if(op.capture?.type===CaptureType.REF){
      const reg=op.capture.source,rows=capturedPcs.get(reg)??[];rows.push(op.pc);capturedPcs.set(reg,rows);
    }
    for(const l of proto.locals){
      const rows=localsByReg.get(l.register)??[];rows.push(l);localsByReg.set(l.register,rows);
    }
    for(let j=1;j+1<original.length&&original.length<=20_000;j++){
      const end=original[j]!,next=original[j+1]!,local=initial.get(next.pc+":"+end.a),line=lineAt(proto,end.pc);
      if(!dead.has(end.pc)||!arithmetic.has(end.opcode)||!local||local.endPc<=next.pc||
         line===undefined||line<proto.lineDefined||(lineAt(proto,next.pc)??-1)<=line||
         capturedPcs.get(end.a)?.some(pc=>pc>=next.pc&&pc<local.endPc))continue;
      const need=new Set(end.uses),matched=[end];
      let good=true;
      for(let i=j-1;i>=0&&j-i<=12&&need.size;i--){
        const op=original[i]!;
        if(lineAt(proto,op.pc)!==line||op.jumpTarget!==undefined||op.defs.length!==1||
           !arithmetic.has(op.opcode)&&!leaf.has(op.opcode)||!need.delete(op.a)){
          good=false;break;
        }
        matched.unshift(op);for(const r of op.uses)need.add(r);
      }
      if(!good||need.size||matched.length<2||matched.slice(1).some(op=>labels.has(op.pc))||
         matched.some(op=>{
           const f=facts?.get(op.pc);
           return !f||resultOf(op,f,proto)===unknown||localsByReg.get(op.a)?.some(other=>
             other!==local&&other.startPc<=op.pc&&other.endPc>op.pc);
         }))continue;
      for(const op of matched)dead.delete(op.pc);
    }
  }
  // Without names, keep only a physically witnessed complete pure
  // authored scalar evaluation followed by allocation of the next live
  // stack slot. Do not create a named source binding from a dead register.
  if(retained&&facts&&dead.size&&!proto.locals.length&&proto.lineInfo&&original.length<=20_000){
    const scalar=new Set([Opcode.MINUS,Opcode.NOT,Opcode.ADD,Opcode.SUB,Opcode.MUL]);
    const literals=new Set([Opcode.LOADNIL,Opcode.LOADB,Opcode.LOADN,Opcode.LOADK,Opcode.LOADKX]);
    const nextProducer=new Set([...literals,Opcode.GETGLOBAL,Opcode.GETIMPORT]);
    const jumps=new Set(original.flatMap(op=>op.jumpTarget===undefined?[]:[op.jumpTarget]));
    const ref=new Set(original.flatMap(op=>op.capture?.type===CaptureType.REF?[op.capture.source]:[]));
    for(let j=1;j+1<original.length;j++){
      const op=original[j]!,next=original[j+1]!,line=lineAt(proto,op.pc);
      if(!dead.has(op.pc)||!scalar.has(op.opcode)||op.a<proto.numParams||ref.has(op.a)||jumps.has(op.pc)||
         next.jumpTarget!==undefined||jumps.has(next.pc)||next.a!==op.a+1||
         !nextProducer.has(next.opcode)||next.defs.length!==1||dead.has(next.pc)||
         !line||(lineAt(proto,next.pc)??0)<=line)continue;
      let read=false,defined=false;
      for(let k=j+2;k<Math.min(original.length,j+10);k++){
        const use=original[k]!;
        if(use.jumpTarget!==undefined||jumps.has(use.pc)||use.defs.includes(op.a))break;
        if(use.uses.includes(next.a)){read=true;break;}
        if(use.defs.includes(next.a)){defined=true;break;}
      }
      if(!read||defined)continue;
      const selected=[op],needed=new Set(op.uses);
      let good=true;
      for(let k=j-1;k>=0&&j-k<=12&&needed.size;k--){
        const input=original[k]!;
        if(lineAt(proto,input.pc)!==line||input.jumpTarget!==undefined||ref.has(input.a)||
           input.a<op.a||input.defs.length!==1||!needed.delete(input.a)||
           !scalar.has(input.opcode)&&!literals.has(input.opcode)){
          good=false;break;
        }
        selected.unshift(input);for(const r of input.uses)needed.add(r);
      }
      if(!good||needed.size||selected.length<2||selected.slice(1).some(x=>jumps.has(x.pc))||
         selected.some(x=>resultOf(x,facts.get(x.pc)??new Map(),proto)===unknown))continue;
      for(const native of selected)dead.delete(native.pc);
    }
  }
  for (let index = 0; index < rewritten.length; index++) {
    const insn = rewritten[index]!;
    if (dead.has(insn.pc)) rewritten[index] = { ...insn, opcode: Opcode.NOP, rawWord: 0, width: 1, aux: undefined,
      jumpTarget: undefined, uses: [], defs: [] };
  }
  const indexOf = new Map(original.map((insn, index) => [insn.pc, index]));
  // Short C-field skips are local instruction bundles. Preserve their landing
  // stub instead of threading it into a distant block and widening the bundle.
  const pinned = new Set(original.filter(insn => insn.opcode === Opcode.LOADB || isFastCall(insn.opcode))
    .flatMap(insn => insn.jumpTarget === undefined ? [] : [insn.jumpTarget]));
  const thread = (pc: number): number => {
    const seen = new Set<number>();
    while (!seen.has(pc) && !pinned.has(pc)) {
      seen.add(pc);
      const index = indexOf.get(pc), insn = index === undefined ? undefined : rewritten[index];
      if (!insn) break;
      if (insn.opcode === Opcode.NOP) { pc = original[index! + 1]?.pc ?? proto.code.length; continue; }
      if (insn.opcode === Opcode.JUMP || insn.opcode === Opcode.JUMPX) { pc = insn.jumpTarget!; continue; }
      break;
    }
    return pc;
  };
  for (let index = 0; index < rewritten.length; index++) {
    const insn = rewritten[index]!;
    if (insn.jumpTarget !== undefined && !isFastCall(insn.opcode)) {
      rewritten[index] = { ...insn, jumpTarget: thread(insn.jumpTarget) };
    }
  }
  // A copied entry test can make the first trip and later trips appear to
  // use different bodies. Link a numeric step to the preparation's entry
  // only if both instruction paths perform the same register operations
  // and converge at the same actual continuations.
  let explicitTargets: ReadonlySet<number> | undefined;
  const equivalentEntries = (first: number, second: number, numericStep?: number): boolean => {
    const pending = [[first, second] as const];
    const visited = new Set<string>();
    let budget = 64;
    let converges = false, endedSeparately = false, revisited = false;
    const commonTargets = new Set<number>();
    const mutableCaptures: number[][] = [];
    while (pending.length) {
      const [left, right] = pending.pop()!;
      const lpc = thread(left), rpc = thread(right);
      if (lpc === rpc) { converges = true; commonTargets.add(lpc); continue; }
      if (--budget < 0 || pinned.has(lpc) || pinned.has(rpc)) return false;
      const key = `${lpc}:${rpc}`;
      if (visited.has(key)) { revisited = true; continue; }
      visited.add(key);
      const li = indexOf.get(lpc), ri = indexOf.get(rpc);
      if (li === undefined || ri === undefined) return false;
      const l = rewritten[li]!, r = rewritten[ri]!;
      // The VM creates a fresh closure on every NEWCLOSURE and consumes its
      // validated child capture packet atomically. A numeric step may enter
      // an exact copy, but only if both copies bind the same stack cells (or
      // values/upvalues) and every path reaches common instructions after
      // the packet. Neither a distinct CLOSEUPVALS nor a native DUPCLOSURE
      // identity check can be compared as part of this proof.
      if (numericStep !== undefined && l.opcode === Opcode.NEWCLOSURE && r.opcode === Opcode.NEWCLOSURE) {
        if (l.rawWord !== r.rawWord) return false;
        const child = prototypes[proto.childProtoIds[l.d] ?? -1];
        if (!child) return false;
        const count = child.numUpvalues;
        const writes = new Set(child.instructions.filter(insn => insn.opcode === Opcode.SETUPVAL).map(insn => insn.b));
        const refs: number[] = [];
        explicitTargets ??= new Set([...original, ...rewritten].flatMap(insn =>
          insn.jumpTarget === undefined ? [] : [insn.jumpTarget]));
        for (let i = 1; i <= count; i++) {
          const a = rewritten[li + i], b = rewritten[ri + i];
          if (--budget < 0 || a?.opcode !== Opcode.CAPTURE || b?.opcode !== Opcode.CAPTURE ||
              a.pc !== l.pc + i || b.pc !== r.pc + i || a.rawWord !== b.rawWord ||
              explicitTargets.has(a.pc) || explicitTargets.has(b.pc)) return false;
          if (a.capture?.type === CaptureType.REF && writes.has(i - 1)) refs.push(a.capture.source);
        }
        // Require positive evidence for a locally mutable capture, rather
        // than rediscovering an allocation that Luau can compile as a load
        // of a shared constant from a capture-free or immutable source.
        if (refs.length === 0) return false;
        const a = rewritten[li + count + 1], b = rewritten[ri + count + 1];
        if (!a || !b || a.opcode === Opcode.CAPTURE || b.opcode === Opcode.CAPTURE) return false;
        mutableCaptures.push(refs);
        pending.push([a.pc, b.pc]);
        continue;
      }
      if (l.opcode !== r.opcode || l.width !== r.width || l.aux !== r.aux ||
          isFastCall(l.opcode) || l.opcode === Opcode.CAPTURE || l.opcode === Opcode.NEWCLOSURE ||
          l.opcode === Opcode.DUPCLOSURE || l.opcode === Opcode.CLOSEUPVALS ||
          l.opcode === Opcode.NAMECALL || l.opcode === Opcode.JUMPBACK || l.opcode === Opcode.FORNLOOP ||
          l.opcode === Opcode.FORNPREP || l.opcode === Opcode.FORGLOOP || l.opcode === Opcode.FORGPREP ||
          l.opcode === Opcode.FORGPREP_INEXT || l.opcode === Opcode.FORGPREP_NEXT || l.opcode === Opcode.PREPVARARGS ||
          l.opcode === Opcode.FINCONSTRUCT || (l.opcode === Opcode.LOADB && l.c !== 0)) return false;
      if (l.jumpTarget === undefined) {
        if (r.jumpTarget !== undefined || l.rawWord !== r.rawWord) return false;
      } else if (r.jumpTarget === undefined || l.a !== r.a) return false;
      const le = successors(l, original[li + 1]?.pc), re = successors(r, original[ri + 1]?.pc);
      if (le.length !== re.length) return false;
      if (le.length === 0) endedSeparately = true;
      for (let i = 0; i < le.length; i++) pending.push([le[i]!, re[i]!]);
    }
    if (!converges || mutableCaptures.length === 0) return converges;
    if (endedSeparately || revisited) return false;
    // Every paired path leads into the same actual region. Require a
    // single-path shared close of each closure's mutable capture before
    // this numeric latch, not an equal-looking close from a different
    // predecessor or a close performed only on loop exhaustion.
    for (const target of commonTargets) {
      let current = target;
      let closesFrom = proto.maxStackSize;
      for (let steps = 0; current !== numericStep && steps < 24; steps++) {
        const index = indexOf.get(current);
        if (index === undefined) return false;
        const entry = rewritten[index]!;
        if (entry.opcode === Opcode.CLOSEUPVALS) closesFrom = Math.min(closesFrom, entry.a);
        const targets = successors(entry, original[index + 1]?.pc);
        if (targets.length !== 1) return false;
        current = thread(targets[0]!);
      }
      if (current !== numericStep || !mutableCaptures.every(refs => refs.some(reg => reg >= closesFrom))) return false;
    }
    return true;
  };
  if (!allocationSuffixesOnly && proto.locals.length === 0) {
    const shortWindowPcs = new Set<number>();
    for (const insn of original) if (insn.jumpTarget !== undefined &&
        (insn.opcode === Opcode.LOADB || isFastCall(insn.opcode) || insn.opcode === Opcode.FINCONSTRUCT)) {
      for (let pc = insn.pc; pc <= insn.jumpTarget; pc++) shortWindowPcs.add(pc);
    }
    const truthTest = (pc: number) => {
      const at = indexOf.get(pc);
      if (at === undefined || shortWindowPcs.has(pc)) return undefined;
      const insn = rewritten[at]!;
      if (insn.opcode !== Opcode.JUMPIF && insn.opcode !== Opcode.JUMPIFNOT) return undefined;
      const targets = successors(insn, original[at + 1]?.pc).map(thread);
      if (targets.length !== 2) return undefined;
      return { targets, key: [insn.opcode, insn.a, ...targets].join(":") };
    };
    const redirectEntry = (pc: number, target: number) => {
      const index = indexOf.get(pc)!;
      rewritten[index] = { ...rewritten[index]!, opcode: Opcode.JUMP, rawWord: encodeAd(Opcode.JUMP, 0, 0),
        width: 1, aux: undefined, a: 0, jumpTarget: target, uses: [], defs: [] };
    };
    const preparations = new Map<number, Array<{ entry: number; exit: number }>>();
    for (const [index, insn] of rewritten.entries()) {
      if (insn.opcode !== Opcode.FORNPREP || insn.jumpTarget === undefined || original[index + 1] === undefined) continue;
      const prep = { entry: thread(original[index + 1]!.pc), exit: insn.jumpTarget };
      const group = preparations.get(insn.a);
      if (group) group.push(prep);
      else preparations.set(insn.a, [prep]);
    }
    for (const [index, insn] of rewritten.entries()) {
      if (insn.opcode !== Opcode.FORNLOOP || insn.jumpTarget === undefined || original[index + 1] === undefined) continue;
      const entries = preparations.get(insn.a);
      if (!entries || entries.length > 24) continue;
      const target = insn.jumpTarget;
      if (entries.length === 1) {
        const prep = entries[0]!;
        if (prep.entry !== target) {
          if (!equivalentEntries(prep.entry, target, insn.pc)) continue;
          rewritten[index] = { ...insn, jumpTarget: prep.entry };
        }
        // A zero-trip or break path and normal exhaustion can land on copies
        // of the same enclosing test even when the outer loop is reducible.
        // Compare the tests before any close, call or other exit work.
        const skipped = thread(prep.exit), exhausted = thread(original[index + 1]!.pc);
        if (skipped !== exhausted) {
          const test = truthTest(skipped);
          if (test && test.key === truthTest(exhausted)?.key) redirectEntry(exhausted, skipped);
        }
        continue;
      }
      // Register reuse is not loop ownership. A unique candidate must
      // agree on both the repeated entry and the exhausted continuation.
      // Keep the stronger closure proof confined to the single-prep case.
      const exhausted = thread(original[index + 1]!.pc);
      const matching = entries.filter(prep => equivalentEntries(prep.exit, exhausted) &&
        equivalentEntries(prep.entry, target));
      if (matching.length === 1 && matching[0]!.entry !== target) {
        rewritten[index] = { ...insn, jumpTarget: matching[0]!.entry };
      }
    }

    // A surviving interruptible backedge names the loop entry. Rejoin an
    // equivalent copied prelude, even if its prefix was appended to a
    // predecessor's straight instructions rather than a separate block.
    const heads = new Set(rewritten.flatMap(insn => insn.opcode === Opcode.JUMPBACK &&
      insn.jumpTarget !== undefined ? [insn.jumpTarget] : []));
    const comparisonPrefix = (start: number): number[] | undefined => {
      const index = indexOf.get(start);
      if (index === undefined) return undefined;
      const initial = rewritten[index]!;
      const next = original[index + 1]?.pc;
      if (initial.opcode !== Opcode.LOADB || initial.b !== 0 || initial.jumpTarget !== undefined ||
          next === undefined) return undefined;
      const test = thread(next);
      const at = indexOf.get(test);
      if (at === undefined || rewritten[at]!.opcode !== Opcode.JUMPIFNOTLT) return undefined;
      return [start, test];
    };
    const comparisonHeads = new Set(rewritten.filter(insn => comparisonPrefix(insn.pc)).map(insn => insn.pc));
    // A copied repeat restart can be the taken or the fallthrough edge
    // of the until test. It need not retain a dedicated JUMPBACK opcode.
    const repeatHeads = new Set(heads);
    for (const [index, insn] of rewritten.entries()) {
      if (insn.opcode !== Opcode.JUMPIF && insn.opcode !== Opcode.JUMPIFNOT) continue;
      for (const pc of successors(insn, original[index + 1]?.pc)) repeatHeads.add(thread(pc));
    }
    if (repeatHeads.size || comparisonHeads.size > 1) {
      const opcodeKey = (insn: DecodedInstruction) => `${insn.opcode}:${insn.jumpTarget === undefined
        ? insn.rawWord : insn.a}:${insn.aux ?? ""}`;
      const candidates = new Map<string, number[]>();
      for (const [idx, insn] of rewritten.entries()) {
        if (heads.has(insn.pc) || shortWindowPcs.has(insn.pc) || insn.pc === 0 || insn.opcode === Opcode.NOP ||
            insn.opcode === Opcode.JUMP || insn.opcode === Opcode.JUMPX) continue;
        const key = opcodeKey(insn);
        const group = candidates.get(key);
        if (!group) candidates.set(key, [idx]);
        else if (group.length <= 24) group.push(idx);
      }
      // A cloned while guard can read length (including __len) before
      // branching. Only redirect the whole, exact guard: the opcode pair
      // executes once in the same order and sees the original registers.
      let incomingToLengthTest: ReadonlySet<number> | undefined;
      const lengthGuard = (start: number): string | undefined => {
        const at = indexOf.get(start);
        if (at === undefined || shortWindowPcs.has(start)) return undefined;
        const length = rewritten[at]!, cmp = original[at + 1];
        if (length.opcode !== Opcode.LENGTH || original[at]!.opcode !== Opcode.LENGTH ||
            !cmp || (cmp.opcode !== Opcode.JUMPIFLE && cmp.opcode !== Opcode.JUMPIFNOTLE &&
                     cmp.opcode !== Opcode.JUMPIFLT && cmp.opcode !== Opcode.JUMPIFNOTLT) ||
            rewritten[at + 1]!.opcode !== cmp.opcode || shortWindowPcs.has(cmp.pc) ||
            (cmp.a !== length.a && cmp.aux !== length.a)) return undefined;
        incomingToLengthTest ??= new Set([...original, ...rewritten].flatMap(insn =>
          insn.jumpTarget === undefined ? [] : [insn.jumpTarget]));
        if (incomingToLengthTest.has(cmp.pc)) return undefined;
        const plainTarget = (initial: number | undefined): number | undefined => {
          let pc = initial;
          for (let i = 0; pc !== undefined && i < 20; i++) {
            const index = indexOf.get(pc);
            if (index === undefined || pinned.has(pc)) return undefined;
            const insn = original[index]!;
            if (insn.opcode === Opcode.JUMPX || insn.opcode === Opcode.JUMPBACK) return undefined;
            if (insn.opcode === Opcode.JUMP) { pc = insn.jumpTarget; continue; }
            if (insn.opcode === Opcode.NOP) { pc = original[index + 1]?.pc; continue; }
            return pc;
          }
          return undefined;
        };
        const fall = plainTarget(original[at + 2]?.pc), taken = plainTarget(cmp.jumpTarget);
        if (fall === undefined || taken === undefined || fall === taken) return undefined;
        return [length.rawWord, cmp.opcode, cmp.a, cmp.aux, fall, taken].join(":");
      };
      // Padded entry copies can also feed the very same comparison rather
      // than copies of it. Use the already-proven dead scalar/folded branch
      // facts for the bounded path AFTER LENGTH. Do not skip original
      // interruptible jumps, open captures, or VM instruction bundles.
      const sharedLengthComparison = (start: number): number | undefined => {
        const at = indexOf.get(start);
        if (at === undefined || shortWindowPcs.has(start) ||
            original[at]!.opcode !== Opcode.LENGTH || rewritten[at]!.opcode !== Opcode.LENGTH) return undefined;
        const register = original[at]!.a;
        let index = at + 1;
        for (let steps = 0; steps < 12; steps++) {
          const insn = original[index], normalized = rewritten[index];
          if (!insn || !normalized || shortWindowPcs.has(insn.pc) || pinned.has(insn.pc)) return undefined;
          if (insn.opcode === Opcode.JUMPX || insn.opcode === Opcode.JUMPBACK) return undefined;
          if (normalized.opcode === Opcode.NOP && (insn.opcode === Opcode.NOP || dead.has(insn.pc))) {
            index++; continue;
          }
          if (insn.opcode === Opcode.JUMP && insn.jumpTarget !== undefined) {
            index = indexOf.get(insn.jumpTarget) ?? -1; continue;
          }
          const state = facts?.get(insn.pc);
          const known = state === undefined ? undefined : branchOf(insn, state, proto);
          if (known !== undefined && normalized.opcode === (known ? Opcode.JUMP : Opcode.NOP)) {
            index = known ? indexOf.get(insn.jumpTarget ?? -1) ?? -1 : index + 1;
            continue;
          }
          return (insn.opcode === Opcode.JUMPIFLE || insn.opcode === Opcode.JUMPIFNOTLE ||
                  insn.opcode === Opcode.JUMPIFLT || insn.opcode === Opcode.JUMPIFNOTLT) &&
            normalized.opcode === insn.opcode && (insn.a === register || insn.aux === register) ? insn.pc : undefined;
        }
        return undefined;
      };
      // A peeled first iteration may duplicate the accumulator update and
      // iterator CALL but use the same result copies and exit/latch afterward.
      // Pair the entire prefix, including the observable call; only ordinary
      // JUMPs or NOPs may connect it to the common suffix.
      const plainPrefixPc = (start: number | undefined): number | undefined => {
        let pc = start;
        for (let steps = 0; pc !== undefined && steps < 20; steps++) {
          const at = indexOf.get(pc);
          if (at === undefined || shortWindowPcs.has(pc) || pinned.has(pc)) return undefined;
          const insn = original[at]!;
          if (insn.opcode === Opcode.JUMP && rewritten[at]!.opcode === Opcode.JUMP) { pc = insn.jumpTarget; continue; }
          if (insn.opcode === Opcode.NOP && rewritten[at]!.opcode === Opcode.NOP) { pc = original[at + 1]?.pc; continue; }
          if (insn.opcode === Opcode.JUMPX || insn.opcode === Opcode.JUMPBACK) return undefined;
          return pc;
        }
        return undefined;
      };
      const matchesIteratorPrefix = (start: number, other: number): boolean => {
        let left: number | undefined = start, right: number | undefined = other;
        for (let step = 0; step < 14; step++) {
          if (left === undefined || right === undefined || left === right) return false;
          const li = indexOf.get(left)!, ri = indexOf.get(right)!;
          const l = original[li]!, r = original[ri]!;
          if (l.rawWord !== r.rawWord || l.aux !== r.aux ||
              l.opcode !== rewritten[li]!.opcode || r.opcode !== rewritten[ri]!.opcode) return false;
          left = plainPrefixPc(original[li + 1]?.pc);
          right = plainPrefixPc(original[ri + 1]?.pc);
          if (step === 0) continue; // verified accumulator operation by caller
          if (l.opcode === Opcode.CALL) {
            // Also allow the result call itself to be shared after the moves.
            return l.b > 1 && l.c > 2 && left !== undefined && left === right;
          }
          if (l.opcode !== Opcode.MOVE) return false;
          if (left !== undefined && left === right) {
            const call = original[indexOf.get(left)!]!;
            return call.opcode === Opcode.CALL && call.b > 1 && call.c > 2;
          }
        }
        return false;
      };
      for (const head of heads) {
        const idx = indexOf.get(head);
        if (idx === undefined || shortWindowPcs.has(head)) continue;
        const h = rewritten[idx]!;
        if (h.opcode === Opcode.LENGTH) {
          const key = lengthGuard(head), shared = sharedLengthComparison(head), entries = candidates.get(opcodeKey(h));
          if ((key !== undefined || shared !== undefined) && entries && entries.length <= 24) for (const c of entries) {
            const candidate = rewritten[c]!;
            if ((key !== undefined && lengthGuard(candidate.pc) === key) ||
                (shared !== undefined && sharedLengthComparison(candidate.pc) === shared)) redirectEntry(candidate.pc, head);
          }
          continue;
        }
        if ((h.opcode === Opcode.MUL || h.opcode === Opcode.ADD || h.opcode === Opcode.SUB) && h.a === h.b &&
            original[idx]!.rawWord === h.rawWord) {
          const entries = candidates.get(opcodeKey(h));
          if (entries && entries.length <= 24) for (const at of entries) {
            const candidate = rewritten[at]!;
            if (matchesIteratorPrefix(head, candidate.pc)) redirectEntry(candidate.pc, head);
          }
        }
        // Limit this second proof to a guarded pre-test. A repeat body's
        // first real effects must not be moved into a pre-test region.
        const prefix = new Set([Opcode.LOADNIL, Opcode.LOADB, Opcode.LOADN, Opcode.LOADK, Opcode.LOADKX,
          Opcode.MOVE, Opcode.NOT]);
        let testPc = head;
        let hasTest = false;
        for (let step = 0; step < 6; step++) {
          const at = indexOf.get(testPc);
          if (at === undefined || shortWindowPcs.has(testPc)) break;
          const entry = rewritten[at]!;
          if (entry.jumpTarget !== undefined && !unconditional(entry) && !isFastCall(entry.opcode) &&
              entry.opcode !== Opcode.FORNLOOP && entry.opcode !== Opcode.FORNPREP &&
              entry.opcode !== Opcode.FORGLOOP && entry.opcode !== Opcode.FINCONSTRUCT) { hasTest = true; break; }
          if (!prefix.has(entry.opcode) || entry.jumpTarget !== undefined || original[at + 1] === undefined) break;
          testPc = thread(original[at + 1]!.pc);
        }
        if (!hasTest) continue;
        const entries = candidates.get(opcodeKey(h));
        if (!entries || entries.length > 24) continue;
        for (const c of entries) {
          const candidate = rewritten[c]!;
          if (!equivalentEntries(head, candidate.pc)) continue;
          redirectEntry(candidate.pc, head);
        }
      }
      // A peeled repeat iteration can dispatch directly to distinct SCC
      // entries, while later trips run separate clones of its prefix. Restore
      // a single loop entry only when the entry and all restarts are certified.
      const repeatPrefixes = new Set([
        Opcode.LOADNIL, Opcode.LOADB, Opcode.LOADN, Opcode.LOADK, Opcode.LOADKX, Opcode.MOVE,
        Opcode.NOT, Opcode.ADD, Opcode.ADDK, Opcode.MOD, Opcode.MODK,
      ]);
      const repeatTests = new Set([
        Opcode.JUMPIFEQ, Opcode.JUMPIFNOTEQ, Opcode.JUMPXEQKN,
        Opcode.JUMPIFLT, Opcode.JUMPIFLE, Opcode.JUMPIFNOTLT, Opcode.JUMPIFNOTLE,
      ]);
      const repeatPrefix = (start: number): number[] | undefined => {
        let current = start;
        const path: number[] = [];
        for (let step = 0; step < 8; ++step) {
          const index = indexOf.get(current);
          if (index === undefined || shortWindowPcs.has(current)) return undefined;
          const entry = rewritten[index]!;
          path.push(current);
          if (repeatTests.has(entry.opcode)) return step > 0 ? path : undefined;
          if (!repeatPrefixes.has(entry.opcode) || entry.jumpTarget !== undefined ||
              original[index + 1] === undefined) return undefined;
          current = thread(original[index + 1]!.pc);
        }
        return undefined;
      };
      type Edges = Map<number, number[]>;
      let graph: {forward: Edges, reverse: Edges} | undefined;
      const collectEdges = (): {forward: Edges, reverse: Edges} => {
        const forward: Edges = new Map(), reverse: Edges = new Map();
        const pending = [thread(original[0]!.pc)];
        while (pending.length) {
          const pc = pending.pop()!;
          if (forward.has(pc)) continue;
          const index = indexOf.get(pc);
          if (index === undefined) continue;
          const targets = successors(rewritten[index]!, original[index + 1]?.pc).map(thread);
          forward.set(pc, targets);
          for (const target of targets) {
            const parents = reverse.get(target);
            if (parents) parents.push(pc); else reverse.set(target, [pc]);
            pending.push(target);
          }
        }
        return {forward, reverse};
      };
      const visit = (start: number, edges: Edges, within?: ReadonlySet<number>): Set<number> | undefined => {
        const pending = [start], visited = new Set<number>();
        while (pending.length) {
          const pc = pending.pop()!;
          if (visited.has(pc) || (within && !within.has(pc))) continue;
          visited.add(pc);
          if (visited.size > 512) return undefined;
          pending.push(...(edges.get(pc) ?? []));
        }
        return visited;
      };
      for (const head of new Set([...heads, ...comparisonHeads, ...repeatHeads])) {
        // A short-circuit local condition may have no surviving JUMPBACK:
        // the copied comparison dispatches straight to two SCC entrances.
        const comparison = !heads.has(head) && comparisonHeads.has(head);
        const prefixAt = comparison ? comparisonPrefix : repeatPrefix;
        const usablePrefix = (pc: number): number[] | undefined => {
          const path = prefixAt(pc);
          return path?.every(at => !shortWindowPcs.has(at)) ? path : undefined;
        };
        const index = indexOf.get(head);
        if (index === undefined || usablePrefix(head) === undefined) continue;
        const entries = candidates.get(opcodeKey(rewritten[index]!));
        if (!entries?.length || entries.length > 24) continue;
        const equivalent = entries.map(i => rewritten[i]!.pc).filter(pc =>
          pc !== head && usablePrefix(pc) !== undefined && equivalentEntries(pc, head));
        if (equivalent.length === 0) continue;
        graph ??= collectEdges();
        if (!graph.forward.has(head)) continue;
        const before = visit(head, graph.reverse);
        const component = before && visit(head, graph.forward, before);
        if (!component || component.size < 2) continue;
        const outside = equivalent.filter(pc => !component.has(pc) && graph!.forward.has(pc));
        const inside = [head, ...equivalent.filter(pc => component.has(pc))];
        if (outside.length !== 1 || (comparison && inside.length !== 1)) continue;
        const canonical = outside[0]!, prefix = usablePrefix(canonical)!, test = prefix.at(-1)!;
        const entriesToComponent = [...component].filter(pc =>
          graph!.reverse.get(pc)?.some(parent => !component.has(parent)));
        const selected = graph.forward.get(test);
        if (!selected || selected.length !== 2 || entriesToComponent.length !== 2 ||
            !entriesToComponent.every(pc => selected.includes(pc) &&
              graph!.reverse.get(pc)!.every(parent => component.has(parent) || parent === test))) continue;
        if (comparison) {
          const load = rewritten[indexOf.get(canonical)!]!, compare = rewritten[indexOf.get(test)!]!;
          const copyAt = indexOf.get(selected[0]!), checkAt = indexOf.get(selected[1]!);
          if (copyAt === undefined || checkAt === undefined ||
              shortWindowPcs.has(selected[0]!) || shortWindowPcs.has(selected[1]!)) continue;
          const copy = rewritten[copyAt]!, check = rewritten[checkAt]!;
          if (copy.opcode !== Opcode.MOVE || copy.a !== load.a || copy.b !== compare.a ||
              check.opcode !== Opcode.JUMPIF || check.a !== load.a ||
              graph.forward.get(copy.pc)?.length !== 1 || graph.forward.get(copy.pc)?.[0] !== check.pc) continue;
        }
        // A live entrance within a prefix would keep part of that copy alive
        // after replacing its start, leaving another active iteration entry.
        // Require the exact ordered continuations for every clone's test,
        // not merely an eventual common block after additional work.
        const prefixes = [prefix, ...inside.map(pc => usablePrefix(pc)!)];
        if (inside.length === 1) {
          // A distinct internal conditional may be another restart copy
          // that our equality proof refused. Coalescing the exact copy alone
          // would turn only one of the cycle's restart paths into a backedge.
          const tests = new Set(prefixes.map(path => path.at(-1)!));
          if (entriesToComponent.some(pc => graph!.reverse.get(pc)!.some(parent =>
            component.has(parent) && !tests.has(parent) && (graph!.forward.get(parent)?.length ?? 0) > 1))) continue;
        }
        if (!prefixes.every(path => path.slice(1).every((pc, i) =>
              graph!.reverse.get(pc)?.every(parent => parent === path[i])) &&
            graph!.forward.get(path.at(-1)!)?.every((target, i) => target === selected[i]) &&
            graph!.forward.get(path.at(-1)!)?.length === selected.length)) continue;
        for (const pc of inside) redirectEntry(pc, canonical);
        if (comparison) break;
        // Break and exhaustion of a nested loop can have separate copies of
        // the until test. After the restarts coincide, share the test only
        // when it reads the same register and both ordered destinations agree.
        const latches = new Map<string, number>();
        for (const pc of component) {
          const test = truthTest(pc);
          if (!test || !test.targets.includes(canonical) || test.targets.some(target => component.has(target))) continue;
          const prior = latches.get(test.key);
          if (prior === undefined) latches.set(test.key, pc);
          else redirectEntry(pc, prior);
        }
        break;
      }
    }
  }
  if (allocationSuffixesOnly) {
    let factored = false;
    const graph = buildControlFlowGraph({ ...proto, instructions: rewritten });
    // Branch-local calls stay in their original arms. Factor only a fresh
    // allocation and identical inert setup immediately before a common join.
    const protectedPcs = new Set<number>();
    for (const insn of original) {
      if ((isFastCall(insn.opcode) || insn.opcode === Opcode.LOADB || insn.opcode === Opcode.FINCONSTRUCT) &&
          insn.jumpTarget !== undefined) {
        for (let p = insn.pc; p <= insn.jumpTarget; p++) protectedPcs.add(p);
      }
    }
    const select = (block: typeof graph.blocks[number], target: number) => {
      const suffix: DecodedInstruction[] = [];
      for (const insn of block.instructions.slice(-8).reverse()) {
        if (protectedPcs.has(insn.pc) || pinned.has(insn.pc)) return undefined;
        if (insn.opcode === Opcode.NOP || insn.opcode === Opcode.JUMP || insn.opcode === Opcode.JUMPX) continue;
        suffix.push(insn);
        if (insn.opcode === Opcode.NEWTABLE && insn.a === target) return suffix.reverse();
        if (insn.opcode !== Opcode.LOADK && insn.opcode !== Opcode.LOADN && insn.opcode !== Opcode.LOADNIL &&
            insn.opcode !== Opcode.LOADKX && (insn.opcode !== Opcode.LOADB || insn.c !== 0)) return undefined;
      }
      return undefined;
    };
    const ownsOpenTail = (firstId: number, register: number): boolean => {
      const pending = [firstId], seen = new Set<number>();
      let openPc: number | undefined;
      while (pending.length) {
        const id = pending.pop()!;
        if (seen.has(id)) continue;
        if (seen.size >= 8) return false;
        seen.add(id);
        const block = graph.blocks[id]!;
        let found = false;
        for (const insn of block.instructions) {
          // Open packs can touch registers outside the explicit uses/defs
          // arrays. Abort if any such span can include the constructor slot.
          const touchesOpenRange = (insn.call?.argumentCount === "multret" && insn.a + 1 <= register) ||
            (insn.call?.resultCount === "multret" && insn.a <= register) ||
            (insn.opcode === Opcode.GETVARARGS && insn.b === 0 && insn.a <= register) ||
            (insn.opcode === Opcode.RETURN && insn.b === 0 && insn.a <= register) ||
            (insn.opcode === Opcode.SETLIST && insn.c === 0 && insn.b <= register);
          if (touchesOpenRange || insn.defs.includes(register)) return false;
          if (!insn.uses.includes(register)) continue;
          if (insn.opcode === Opcode.SETLIST && insn.a === register && insn.b > register && insn.c === 0) {
            if (openPc !== undefined && openPc !== insn.pc) return false;
            openPc = insn.pc;
            found = true;
            break;
          }
          const ownField = insn.b === register && insn.a !== register &&
            (insn.opcode === Opcode.SETTABLEKS || insn.opcode === Opcode.SETTABLEN ||
              (insn.opcode === Opcode.SETTABLE && insn.c !== register));
          if (!ownField) return false;
        }
        if (found) continue;
        if (!block.successors.length || block.successors.some(successor => successor <= id)) return false;
        pending.push(...block.successors);
      }
      return openPc !== undefined;
    };
    for (const join of graph.blocks) {
      if (join.unreachable || join.predecessors.length !== 2) continue;
      const [left, right] = join.predecessors.map(id => graph.blocks[id]!);
      if (!left || !right || left.unreachable || right.unreachable || left.successors.length !== 1 ||
          right.successors.length !== 1 || left.predecessors.length !== 1 || right.predecessors.length !== 1 ||
          left.predecessors[0] !== right.predecessors[0] || left.id >= join.id || right.id >= join.id) continue;
      const guard = graph.blocks[left.predecessors[0]!]!;
      if (guard.successors.length !== 2 || guard.id >= left.id || guard.id >= right.id) continue;
      const firstWrite = join.instructions.slice(0, 8).find(insn =>
        insn.opcode === Opcode.SETTABLE || insn.opcode === Opcode.SETTABLEKS || insn.opcode === Opcode.SETTABLEN);
      if (!firstWrite) continue;
      const l = select(left, firstWrite.b), r = select(right, firstWrite.b);
      if (!l || !r || l.length !== r.length || l.some((insn, i) =>
        insn.rawWord !== r[i]!.rawWord || insn.aux !== r[i]!.aux) ||
        !ownsOpenTail(join.id, firstWrite.b) || !equivalentEntries(l[0]!.pc, r[0]!.pc)) continue;
      // Keep the allocation on the arm physically closest to the join. This
      // leaves both arms' effectful prefixes intact and makes the allocation
      // the common continuation of the guard's two paths.
      const [from, to] = l[0]!.pc < r[0]!.pc ? [l[0]!, r[0]!] : [r[0]!, l[0]!];
      rewritten[indexOf.get(from.pc)!] = { ...from, opcode: Opcode.JUMP, rawWord: encodeAd(Opcode.JUMP, 0, 0),
        width: 1, aux: undefined, a: 0, jumpTarget: to.pc, uses: [], defs: [] };
      factored = true;
    }
    if (!factored) return proto;
  }
  if (!allocationSuffixesOnly) {
    // A machine-level return can be shared by several producers of the
    // dynamic frame top. Keep the individual CALLs in their original arms;
    // duplicate only the inert terminal RETURN, not a producer or any
    // stateful close/evaluation. Source can then forward each open pack.
    let targets: ReadonlySet<number> | undefined;
    const copies: Array<[number, DecodedInstruction]> = [];
    for (let index = 1; index < rewritten.length; index++) {
      const adapter = rewritten[index]!, producer = rewritten[index - 1]!;
      // JUMPX and JUMPBACK poll the interrupt; don't remove one, or
      // use a thread-resolved target that might have passed through one.
      if (adapter.opcode !== Opcode.JUMP || original[index]!.opcode !== Opcode.JUMP ||
          adapter.jumpTarget === undefined || original[index]!.jumpTarget !== adapter.jumpTarget ||
          producer.call?.resultCount !== "multret" || producer.pc + producer.width !== adapter.pc ||
          pinned.has(adapter.pc)) continue;
      const target = indexOf.get(adapter.jumpTarget);
      const terminal = target === undefined ? undefined : rewritten[target];
      if (terminal?.opcode !== Opcode.RETURN || terminal.b !== 0 || terminal.a !== producer.a) continue;
      // In particular no FASTCALL skip, constructor protocol or other edge
      // can enter the adapter using a different reaching dynamic frame top.
      targets ??= new Set([...original, ...rewritten].flatMap(insn =>
        insn.jumpTarget === undefined ? [] : [insn.jumpTarget]));
      if (targets.has(adapter.pc)) continue;
      copies.push([index, terminal]);
    }
    for (const [index, terminal] of copies) {
      const adapter = rewritten[index]!;
      rewritten[index] = { ...terminal, pc: adapter.pc, originalPc: adapter.originalPc };
    }
  }
  const reachable = new Set<number>(), work = [original[0]!.pc];
  while (work.length) {
    const pc = work.pop()!;
    if (reachable.has(pc)) continue;
    const index = indexOf.get(pc);
    if (index === undefined) continue;
    reachable.add(pc);
    work.push(...successors(rewritten[index]!, original[index + 1]?.pc));
  }
  // Removing a jump that targets its lexical successor rejoins split open
  // result packs; CAPTURE, NAMECALL/CALL and the register protocol stay intact.
  const prepared = new Set<string>();
  for (const insn of rewritten) {
    if (!reachable.has(insn.pc) || insn.opcode !== Opcode.FORNPREP || insn.jumpTarget === undefined) continue;
    const body = original[indexOf.get(insn.pc)! + 1]?.pc;
    if (body !== undefined) prepared.add(`${insn.a}:${thread(body)}:${thread(insn.jumpTarget)}`);
  }
  // A body that always breaks can make FORNLOOP unreachable. Its register
  // protocol still describes the reachable FORNPREP; retain that metadata.
  // A later, dead loop can reuse the same register window. It belongs to a
  // different preparation unless both its body and exit destinations match.
  const loopMarkers = new Set(rewritten.flatMap(insn => {
    if (reachable.has(insn.pc) || insn.opcode !== Opcode.FORNLOOP || insn.jumpTarget === undefined) return [];
    const exit = original[indexOf.get(insn.pc)! + 1]?.pc;
    return exit !== undefined && prepared.has(`${insn.a}:${thread(insn.jumpTarget)}:${thread(exit)}`) ? [insn.pc] : [];
  }));
  const metadata = new Set(loopMarkers);
  for (const pc of loopMarkers) {
    // A shuffled dead step can fall through a dead jump stub to its exit.
    // Retaining the step alone would give it an unrelated physical successor
    // and erase the prep/step protocol needed by source reconstruction.
    let next = original[indexOf.get(pc)! + 1]?.pc;
    const seen = new Set<number>();
    while (next !== undefined && !reachable.has(next) && !seen.has(next)) {
      seen.add(next);
      const index = indexOf.get(next), insn = index === undefined ? undefined : rewritten[index];
      if (!insn || (insn.opcode !== Opcode.NOP && insn.opcode !== Opcode.JUMP && insn.opcode !== Opcode.JUMPX)) break;
      metadata.add(next);
      next = insn.opcode === Opcode.NOP ? original[index! + 1]?.pc : insn.jumpTarget;
    }
  }
  const live = rewritten.filter(insn => (reachable.has(insn.pc) || metadata.has(insn.pc)) &&
    (insn.opcode !== Opcode.NOP || pinned.has(insn.pc)));
  const kept = live.flatMap((insn, index) => {
    if ((insn.opcode !== Opcode.JUMP && insn.opcode !== Opcode.JUMPX) || insn.jumpTarget !== live[index + 1]?.pc) return [insn];
    if (!pinned.has(insn.pc)) return [];
    // A short-skip landing still owns its PC, but a jump to the following
    // instruction is semantically a NOP. Keeping it as a terminator would
    // split the enclosing FASTCALL/constructor region during reconstruction.
    return [{ ...insn, opcode: Opcode.NOP, rawWord: 0, width: 1, aux: undefined,
      jumpTarget: undefined, uses: [], defs: [] }];
  });
  // A pure jump cycle must remain a cycle, never become an empty function.
  if (kept.length === 0) return proto;
  const mapped = new Map<number, number>();
  let size = 0;
  for (const insn of kept) { mapped.set(insn.pc, size); size += insn.width; }
  mapped.set(proto.code.length, size);
  const newPc = (oldPc: number): number | undefined => mapped.get(oldPc) ?? mapped.get(thread(oldPc));
  const words: number[] = [], lines: number[] = [];
  for (const insn of kept) {
    const pc = words.length;
    let word = insn.rawWord;
    if (insn.jumpTarget !== undefined) {
      const target = newPc(insn.jumpTarget);
      if (target === undefined) return proto;
      const offset = target - pc - 1;
      if (isFastCall(insn.opcode) || insn.opcode === Opcode.FINCONSTRUCT) {
        if (offset - 1 < 0 || offset - 1 > 255) return proto;
        word = (word & 0x00ffffff) | ((offset - 1) << 24);
      } else if (insn.opcode === Opcode.LOADB) {
        if (offset < 0 || offset > 255) return proto;
        word = (word & 0x00ffffff) | (offset << 24);
      } else if (insn.opcode === Opcode.JUMPX) word = encodeE(insn.opcode, offset);
      else {
        if (offset < -32768 || offset > 32767) return proto;
        word = encodeAd(insn.opcode, insn.a, offset);
      }
    }
    words.push(word >>> 0); lines.push(lineAt(proto, insn.pc) ?? proto.lineDefined);
    if (insn.width === 2) { words.push(insn.aux!); lines.push(lineAt(proto, insn.pc + 1) ?? proto.lineDefined); }
  }
  const code = Uint32Array.from(words);
  if (code.length === proto.code.length && code.every((word, pc) => word === proto.code[pc])) return proto;
  const instructions = decodeCodeStream(code, proto.constants.length);
  for (let index = 0; index < instructions.length; index++) {
    const insn = instructions[index]!, origin = kept[index]!;
    insn.originalPc = origin.originalPc ?? origin.pc;
  }
  // Source-local intervals are monotonic in this pass. A deleted instruction
  // maps to the next retained boundary, not its jump destination.
  const boundary = (pc: number): number => {
    let low = 0, high = kept.length;
    while (low < high) { const mid = (low + high) >>> 1; if (kept[mid]!.pc < pc) low = mid + 1; else high = mid; }
    return low < kept.length ? mapped.get(kept[low]!.pc)! : size;
  };
  const lineInfo: LineInfo | undefined = proto.lineInfo ? {
    lineGapLog2: 0, deltas: new Uint8Array(lines.length),
    absolute: Int32Array.from(lines.map((line, index) => line - (lines[index - 1] ?? 0))),
  } : undefined;
  return { ...proto, code, instructions, lineInfo,
    locals: proto.locals.map(local => ({ ...local, startPc: boundary(local.startPc), endPc: boundary(local.endPc) })),
    feedback: proto.feedback.map(item => ({ ...item, pc: newPc(item.pc) ?? boundary(item.pc) })),
  };
}
