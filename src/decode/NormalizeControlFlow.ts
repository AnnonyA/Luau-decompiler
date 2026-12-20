import {shareCanonicalNumericAllocationExits} from "./ShareCanonicalNumericAllocationExits.js";
import {shareCopiedCapturedRepeat} from "./ShareCopiedCapturedRepeat.js";
import {shareGuardedListAllocations} from "./ShareGuardedListAllocations.js";
import {shareEquivalentRemainderEntries} from "./ShareEquivalentRemainderEntries.js";
import {sharePrivateOpenResultTail} from "./SharePrivateOpenResultTail.js";
import {shareKnownNilPollingEntry} from "./ShareKnownNilPollingEntry.js";
import {shareLoopPretests} from "./ShareLoopPretests.js";
import {shareCapturedRepeatFrontier} from "./ShareCapturedRepeatFrontier.js";
import {removeDeadNumericPrepMoves} from "./RemoveDeadNumericPrepMoves.js";
import {shareIdenticalVarargLanes, shareOpenVarargFill} from "./ShareIdenticalVarargLanes.js";
import {shareCopiedNumericJoin} from "./ShareCopiedNumericJoin.js";
import {shareCopiedMoveCycleEntry} from "./ShareCopiedMoveCycleEntry.js";
import {shareEquivalentNumericExit, shareTypedNumericFrontiers} from "./ShareTypedNumericFrontiers.js";
import {shareEquivalentNumericEntry} from "./ShareEquivalentNumericEntry.js";
import {splitExternalDispatchEntries} from "./SplitExternalDispatchEntries.js";
import {sharePeeledOrderedEntry} from "./SharePeeledOrderedEntry.js";
import {shareCopiedRepeatUpdate} from "./ShareCopiedRepeatUpdate.js";
import {shareOpenCallListJoin} from "./ShareOpenCallListJoin.js";
import {shareGuardedIndexedCycleEntry} from "./ShareGuardedIndexedCycleEntry.js";
import {shareOrderedCycleEntry} from "./ShareOrderedCycleEntry.js";
import {separateCycleEntry} from "./SeparateCycleEntry.js";
import {shareCopiedNumericLookupEntry} from "./ShareCopiedNumericLookupEntry.js";
import {shareCopiedNumericPretests} from "./ShareCopiedNumericPretests.js";
import {linkDualLaneNumericPrep} from "./DualLaneNumericPrep.js";
import { rejoinRepeatedFirstTrip } from "./RepeatedFirstTrip.js";
import {rejoinCopiedTableLatch} from "./CopiedTableLatch.js";
import {shareNumericFirstEntryPackets} from "./NumericFirstEntryPackets.js";
import { openTailsAt } from "../dataflow/OpenTails.js";
import { successors, unconditional } from "./InstructionEdges.js";
import { isReservedKeyword } from "../reconstruct/Naming.js";
import { findNaturalLoops, type NaturalLoop } from "../cfg/NaturalLoops.js";
import { computeDominators, computePostDominators } from "../cfg/Dominators.js";
import { computeLiveness } from "../dataflow/Liveness.js";
import { findCyclicBlocks, findCyclicComponents } from "../cfg/Cycles.js";
import { buildControlFlowGraph as buildGraph } from "../cfg/ControlFlowGraph.js";
import { joinCopiedNumericCallBody, joinCopiedNumericPrepStepAdapters, splitLoopEntryGuards } from "./LoopEntryGuards.js";
import {shareRepeatedLookupGuards} from "./RepeatedLookupGuards.js";
import { layoutControlFlow } from "./ControlFlowLayout.js";
import { decodeCodeStream, type DecodedInstruction } from "./DecodedInstruction.js";
import { CaptureType, encodeAbc, encodeAd, encodeE, isFastCall, Opcode } from "./Opcode.js";
import { lineAt, type BytecodeModule, type LineInfo, type Prototype } from "./Prototype.js";
import type { LuauConstant } from "./Constant.js";

// Facts name VM registers, not source bindings. No heap values or library
// identities enter this lattice: comparisons may otherwise call metamethods.
const numericJoin = Symbol("definitely numeric");
// A truth-only tag for a fresh table, never a value or identity proof.
const allocatedTableTruth = Symbol("definitely table");
type Scalar = null | boolean | number | string | typeof numericJoin | typeof allocatedTableTruth;
type Facts = Map<number, Scalar>;
const unknown = Symbol("unknown");
type Known = Scalar | typeof unknown;
type FactReader = Pick<Facts, "get">;
type FactTransfer = FactReader & {
  keys(): Iterable<number>;
  delete(register: number): void;
  set(register: number, value: Scalar): void;
};

// Reconstruction may use original debug boundaries to identify a definition.
// A removed load must never lend its name to an earlier surviving register use.
const normalizationSources = new WeakMap<Prototype, Prototype>();
export function normalizationSource(prototype: Prototype): Prototype {
  return normalizationSources.get(prototype) ?? prototype;
}

// These passes read graph structure and return a new Prototype on rewrites.
// Share the graph only within this synchronous normalization invocation;
// exported individual passes and later calls must not see a stale cache.
let normalizationGraphs: WeakMap<Prototype, ReturnType<typeof buildGraph>> | undefined;
function buildControlFlowGraph(prototype: Prototype): ReturnType<typeof buildGraph> {
  const cache = normalizationGraphs;
  if (!cache) return buildGraph(prototype);
  const previous = cache.get(prototype);
  if (previous) return previous;
  const graph = buildGraph(prototype);
  cache.set(prototype, graph);
  return graph;
}

/** Keep the decoder and public disassembly faithful to the supplied bytes. */
export function normalizeControlFlow(module: BytecodeModule): BytecodeModule {
  const outer = normalizationGraphs;
  normalizationGraphs = new WeakMap();
  try {
    return normalizeModule(module);
  } finally {
    normalizationGraphs = outer;
  }
}

// The wider dual-lane pass is optional. Save only its predecessors so
// an expansion guard can retry reconstruction without undoing other passes.
const guardedNumericFallbacks = new WeakMap<BytecodeModule, BytecodeModule>();
export function guardedNumericFallback(module: BytecodeModule): BytecodeModule | undefined {
  return guardedNumericFallbacks.get(module);
}

function normalizeModule(module: BytecodeModule): BytecodeModule {
  const unlinked = new Map<number, Prototype>();
  const prototypes = module.prototypes.map(prototype => {
    const source = hasUnusableLocalDebugInfo(prototype) ? { ...prototype, locals: [] } : prototype;
    // Keep an already-proven common header intact before the literal folder
    // removes only the first-trip tests and leaves extra entries into its body.
    const listSource = shareGuardedListAllocations(source);
    const polledSource = shareKnownNilPollingEntry(listSource);
    const earlyPretests = shareLoopPretests(polledSource);
    const compact = earlyPretests === polledSource ? normalizePrototype(polledSource, module.prototypes) : layoutControlFlow(earlyPretests);
    const laidOut = layoutControlFlow(compact);
    const normalizedLayout = laidOut === compact ? compact : normalizePrototype(laidOut, module.prototypes);
    const laidOutNormalized = laidOut !== compact && normalizedLayout.locals.length === 0 && normalizedLayout.feedback.length === 0 &&
      normalizedLayout.instructions.some(insn => insn.opcode === Opcode.SETLIST && insn.c === 0)
      ? normalizePrototype(normalizedLayout, module.prototypes, true) : normalizedLayout;
    const shared = factorClosedRepeatGate(factorPrivateConstructorArms(shareOpenListLanes(factorRefGuardArms(laidOutNormalized, module.prototypes))), module.prototypes);
    const ready = restoreLiteralFirstWhileTest(shareRepeatParityEntry(shareRefGuardReentry(sharePeeledRepeatContinue(recoverCapturedLoopScratch(threadLiteralLatchEntry(shareStepLessPrepExit(foldStepLessLiteralPrep(shared))))), module.prototypes)));
    const linked = splitLinearOpenConsumer(shareUpvalueLoopHeader(shareKnownFirstRepeatGuard(shareRepeatTableTail(shareNumericLatchTests(linkInvariantNumericGuard(factorCompleteOpenArgumentEntries(factorOpenArgumentEntries(linkNumericStepEntries(threadKnownTruthEntries(linkEquivalentNestedGuard(linkSharedCallEntry(ready))), module.prototypes)))))))));
    const callBodies = joinCopiedNumericCallBody(restoreFirstCapturedRepeatGuard(restoreKnownRepeatBreakTest(threadFirstNumericComparison(splitLoopEntryGuards(shareLengthLoopHeader(shareLoopLengthSetup(shareCallSetupPrefix(shareLiteralCounterEntry(shareRefResetRepeat(sharePollingLoopEntry(shareInlinedLoopExitGuard(shareInitialCapturedTableCell(linked))), module.prototypes))))))))));
    const restored = restorePeeledCapturedWhileEntry(joinCopiedNumericPrepStepAdapters(factorVarargConsumerJoin(callBodies)), module.prototypes);
    const joinedLookups = joinCopiedNumericCallBody(restored,true);
    const prior = joinedLookups === restored ? restored : layoutControlFlow(joinedLookups);
    const sharedLookups = rejoinCopiedTableLatch(shareRepeatedLookupGuards(prior));
    const placed = sharedLookups === prior ? prior : layoutControlFlow(sharedLookups);
    const numericEntries = shareNumericFirstEntryPackets(placed, module.prototypes);
    const numericLayout = numericEntries === placed ? placed : layoutControlFlow(numericEntries);
    const sharedFirstTrip = laidOut !== compact ? rejoinRepeatedFirstTrip(numericLayout) : numericLayout;
    const latest = sharedFirstTrip === numericLayout ? numericLayout : layoutControlFlow(sharedFirstTrip);
    const sharedEntry = shareScalarLoopEntry(latest);
    const entryLayout = sharedEntry === latest ? latest : layoutControlFlow(sharedEntry);
    const singleTrip = resolveSingleTripWhile(entryLayout);
    const singleTripLayout = singleTrip === latest ? latest : normalizePrototype(layoutControlFlow(singleTrip), module.prototypes);
    const inner = shareCopiedInnerPretests(linkDualLaneNumericPrep(singleTripLayout));
    const refresh = shareCopyOfLoopRefresh(inner);
    const entry = separateCycleEntry(shareGuardedIndexedCycleEntry(shareCopiedCycleEntryLookup(refresh)));
    const lookupLayout = entry === refresh ? entry : layoutControlFlow(entry);
    const joined = normalizeCopiedShortCircuit(lookupLayout, module.prototypes);
    const pretest = shareOrderedCycleEntry(shareCopiedCycleComparison(joined));
    const last = pretest === joined ? pretest : normalizePrototype(layoutControlFlow(pretest), module.prototypes);
    const sharedTail = shareEquivalentRepeatUpdate(last);
    const repeatedTail = sharedTail === last ? last : normalizePrototype(layoutControlFlow(sharedTail), module.prototypes);
    const sharedPack = factorOpenArgumentEntries(repeatedTail,true);
    const withNumericLookup = shareCopiedNumericLookupEntry(shareCopiedNumericPretests(sharedPack === repeatedTail ? repeatedTail : normalizePrototype(layoutControlFlow(sharedPack), module.prototypes)));
    const repeated = shareCopiedRepeatUpdate(shareOpenCallListJoin(withNumericLookup));
    const ordered = sharePeeledOrderedEntry(repeated);
    const positioned = ordered === repeated ? repeated : layoutControlFlow(ordered);
    const split = splitExternalDispatchEntries(positioned);
    const dispatched = split === positioned ? positioned : layoutControlFlow(split);
    const numericEntry = shareEquivalentNumericEntry(dispatched);
    const positionedNumeric = numericEntry === dispatched ? dispatched : layoutControlFlow(numericEntry);
    const fixedConsumerPack = factorOpenArgumentEntries(positionedNumeric, false, true);
    const withFixedConsumerPack = fixedConsumerPack === positionedNumeric ? positionedNumeric :
      normalizePrototype(layoutControlFlow(fixedConsumerPack), module.prototypes);
    const typed = shareTypedNumericFrontiers(shareOpenVarargFill(shareIdenticalVarargLanes(shareCopiedNumericJoin(shareCopiedMoveCycleEntry(withFixedConsumerPack)))));
    const typedLayout = typed === withFixedConsumerPack ? typed : normalizePrototype(layoutControlFlow(typed), module.prototypes);
    let dualLane = linkDualLaneNumericPrep(typedLayout, true);
    if (dualLane === typedLayout) {
      let provenPrep: number | undefined;
      const sharedExit = shareEquivalentNumericExit(typedLayout, pc => { provenPrep = pc; });
      if (provenPrep !== undefined) {
        const linkedExit = linkDualLaneNumericPrep(sharedExit, true, provenPrep);
        if (linkedExit !== sharedExit) dualLane = linkedExit;
      }
    }
    const linkedLayout = dualLane === typedLayout ? typedLayout : layoutControlFlow(dualLane);
    const cleanPrep = removeDeadNumericPrepMoves(linkedLayout);
    const cleanLayout = cleanPrep === linkedLayout ? linkedLayout : layoutControlFlow(cleanPrep);
    const canonicalExits = shareCanonicalNumericAllocationExits(cleanLayout);
    const sharedRepeat = shareCopiedCapturedRepeat(shareCapturedRepeatFrontier(canonicalExits));
    const repeatLayout = sharedRepeat === cleanLayout ? cleanLayout : layoutControlFlow(sharedRepeat);
    const sharedPretests = shareLoopPretests(repeatLayout);
    const pretestLayout = sharedPretests === repeatLayout ? repeatLayout : layoutControlFlow(sharedPretests);
    const polled = shareKnownNilPollingEntry(pretestLayout);
    const pollLayout = polled === pretestLayout ? pretestLayout : layoutControlFlow(polled);
    const resultTail = sharePrivateOpenResultTail(pollLayout);
    const tailLayout = resultTail === pollLayout ? pollLayout : layoutControlFlow(resultTail);
    const remainderEntries = shareEquivalentRemainderEntries(tailLayout);
    const remainderLayout = remainderEntries === tailLayout ? tailLayout : layoutControlFlow(remainderEntries);
    const guardedLists = shareGuardedListAllocations(remainderLayout);
    const guardedListLayout = guardedLists === remainderLayout ? remainderLayout : layoutControlFlow(guardedLists);
    const copiedArithmetic = shareCopiedCycleEntryLookup(guardedListLayout,true);
    const copiedSubtract = shareCopiedSubtractionEntry(copiedArithmetic);
    const subtractionLayout = copiedSubtract === guardedListLayout ? guardedListLayout : layoutControlFlow(copiedSubtract);
    const directLookup = shareCopiedNumericLookupEntry(subtractionLayout, true);
    const normalized = directLookup === subtractionLayout ? subtractionLayout : layoutControlFlow(directLookup);
    if (dualLane !== typedLayout) {
      unlinked.set(prototype.id, typedLayout);
      if (typedLayout !== prototype) normalizationSources.set(typedLayout, normalizationSource(source));
    }
    if (normalized !== prototype) normalizationSources.set(normalized, normalizationSource(source));
    return normalized;
  });
  if (!prototypes.some((prototype, index) => prototype !== module.prototypes[index])) return module;
  const normalized = { ...module, prototypes };
  if (unlinked.size) guardedNumericFallbacks.set(normalized, {
    ...module, prototypes: prototypes.map(prototype => unlinked.get(prototype.id) ?? prototype),
  });
  return normalized;
}

/** Share two identical update-and-test packets when their continuing
 * paths refresh the same register from the same upvalue before the selector.
 * In that shape the selector only chooses physical copies of one operation. */
export function shareEquivalentRepeatUpdate(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length || proto.instructions.length > 4096 ||
      !proto.instructions.some(i=>i.opcode===Opcode.JUMPBACK) ||
      !proto.instructions.some(i=>i.opcode===Opcode.SETUPVAL)) return proto;
  const cfg=buildControlFlowGraph(proto);
  const pinned=new Set<number>();
  for(const i of proto.instructions){
    if(i.jumpTarget!==undefined&&(isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT))
      for(let pc=i.pc;pc<=i.jumpTarget;pc++) pinned.add(pc);
  }
  for(const head of cfg.blocks){
    const guard=head.instructions.at(-1);
    if(head.unreachable||!guard||(guard.opcode!==Opcode.JUMPIF&&guard.opcode!==Opcode.JUMPIFNOT)||
      pinned.has(guard.pc)||head.branch===undefined||head.fallthrough===undefined||head.branch===head.fallthrough)continue;
    const branched=cfg.blocks[head.branch]!, linear=cfg.blocks[head.fallthrough]!;
    if(branched.predecessors.length!==1||linear.predecessors.length!==1||branched.instructions.length!==4||
      linear.instructions.length!==4||branched.branch!==linear.branch||branched.branch===undefined||
      branched.fallthrough===undefined||linear.fallthrough===undefined)continue;
    const [update,write,read,test]=branched.instructions;
    const [a,b,c,t]=linear.instructions;
    if(!update||!write||!read||!test||!a||!b||!c||!t||update.opcode!==Opcode.MODK||
      write.opcode!==Opcode.SETUPVAL||read.opcode!==Opcode.GETUPVAL||test.opcode!==Opcode.JUMPXEQKN||
      update.a!==write.a||read.b!==write.b||test.a!==read.a||
      update.rawWord!==a.rawWord||write.rawWord!==b.rawWord||read.rawWord!==c.rawWord||
      test.a!==t.a||test.opcode!==t.opcode||test.aux!==t.aux)continue;
    const back=cfg.blocks[branched.fallthrough]!, refresh=cfg.blocks[linear.fallthrough]!;
    if(back.instructions.length!==1||back.instructions[0]?.opcode!==Opcode.JUMPBACK||back.successors.length!==1||
      refresh.instructions.length!==2||refresh.instructions[0]?.opcode!==Opcode.GETUPVAL||
      refresh.instructions[1]?.opcode!==Opcode.JUMP||refresh.successors.length!==1||refresh.successors[0]!==head.id)continue;
    const entry=cfg.blocks[back.successors[0]!]!;
    if(entry.instructions.length!==1||entry.instructions[0]?.rawWord!==refresh.instructions[0].rawWord||
      entry.successors.length!==1||entry.successors[0]!==head.id||
      [head.id,branched.id,linear.id,back.id,refresh.id,entry.id].includes(branched.branch))continue;
    const offset=branched.startPc-guard.pc-1;
    if(offset<0||offset>32767)continue;
    const code=proto.code.slice();
    code[guard.pc]=encodeAd(Opcode.JUMP,0,offset);
    const instructions=decodeCodeStream(code,proto.constants.length);
    for(const [j,i] of instructions.entries())i.originalPc=proto.instructions[j]!.originalPc??proto.instructions[j]!.pc;
    return {...proto,code,instructions};
  }
  return proto;
}

/** Both sides of a preheader selector may enter the same loop header,
 * with one side taking a scalar-only adapter. Remove that detour only
 * when every scratch write is overwritten before it can be observed. */
export function shareScalarLoopEntry(proto: Prototype): Prototype {
  const ops = proto.instructions;
  if (proto.locals.length || proto.feedback.length || ops.length > 4096 ||
      !ops.some(i => i.jumpTarget !== undefined && i.jumpTarget < i.pc)) return proto;
  const cfg = buildControlFlowGraph(proto);
  const at = new Map(ops.map((i,n) => [i.pc,n]));
  const refs = new Set(ops.flatMap(i => i.capture?.type === CaptureType.REF ? [i.capture.source] : []));
  const pinned = new Set<number>();
  for (const i of ops) if (i.jumpTarget !== undefined &&
      (isFastCall(i.opcode) || i.opcode === Opcode.FINCONSTRUCT || i.opcode === Opcode.LOADB)) {
    for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
  }
  const literal = (op: DecodedInstruction): boolean =>
    op.opcode === Opcode.LOADN || op.opcode === Opcode.LOADK || op.opcode === Opcode.LOADKX ||
    op.opcode === Opcode.LOADNIL || op.opcode === Opcode.LOADB && op.c === 0;
  const scalarWrites = (op: DecodedInstruction): boolean => literal(op) || op.opcode === Opcode.MOVE;
  const next = (op: DecodedInstruction, facts: Facts): number | undefined => {
    if (pinned.has(op.pc)) return;
    const fall = ops[at.get(op.pc)! + 1]?.pc;
    if (scalarWrites(op)) {
      transfer(op, facts, proto, refs);
      return fall;
    }
    if (op.opcode === Opcode.NOP) return fall;
    if (op.opcode === Opcode.JUMP || op.opcode === Opcode.JUMPX) return op.jumpTarget;
    if (op.jumpTarget === undefined) {
      const lhs = facts.get(op.b);
      const rhs = op.opcode === Opcode.ADDK ? constant(proto.constants[op.c]) : unknown;
      if (typeof lhs !== "number" || typeof rhs !== "number") return;
      facts.set(op.a, lhs + rhs);
      return fall;
    }
    if (op.opcode !== Opcode.JUMPIF && op.opcode !== Opcode.JUMPIFNOT &&
        op.uses.some(r => typeof facts.get(r) !== "number")) return;
    if (op.opcode === Opcode.JUMPXEQKS) return;
    const decision = branchOf(op, facts, proto);
    if (decision !== undefined) return decision ? op.jumpTarget : fall;
  };
  for (const component of findCyclicComponents(cfg)) {
    if (component.length > 16) continue;
    const loop = new Set(component);
    const incoming = component.flatMap(id => cfg.blocks[id]!.predecessors
      .filter(parent => !loop.has(parent) && !cfg.blocks[parent]!.unreachable).map(parent => ({id,parent})));
    if (incoming.length !== 2 || incoming[0]!.parent !== incoming[1]!.parent) continue;
    const parent = cfg.blocks[incoming[0]!.parent]!;
    const guard = parent.instructions.at(-1)!;
    if (parent.successors.length !== 2 || parent.fallthrough === undefined ||
        !incoming.some(edge => edge.id === parent.fallthrough) ||
        (guard.opcode !== Opcode.JUMPIF && guard.opcode !== Opcode.JUMPIFNOT) || pinned.has(guard.pc)) continue;
    const header = cfg.blocks[parent.fallthrough]!.startPc;
    const initial: Facts = new Map();
    const init: DecodedInstruction[] = [];
    for (const op of parent.instructions.slice(-13,-1).reverse()) {
      if (pinned.has(op.pc) || (!scalarWrites(op) && op.opcode !== Opcode.NOP)) break;
      init.push(op);
    }
    for (const op of init.reverse()) transfer(op,initial,proto,refs);
    const detour = new Map(initial), dirty = new Set<number>();
    let pc = guard.jumpTarget, budget = 12;
    while (pc !== undefined && pc !== header && budget-- > 0) {
      const op = ops[at.get(pc) ?? -1];
      if (!op || !loop.has(cfg.blockOfPc.get(pc) ?? -1) || op.defs.some(r => refs.has(r))) break;
      for (const r of op.defs) dirty.add(r);
      pc = next(op, detour);
    }
    if (pc !== header) continue;
    // No stack-top operation, metamethod, or open argument can be skipped
    // while the two paths have different register values.
    const before = new Map(initial);
    budget = 16;
    while (dirty.size && pc !== undefined && budget-- > 0) {
      const op: DecodedInstruction | undefined = ops[at.get(pc) ?? -1];
      if (!op || op.uses.some(r => dirty.has(r))) break;
      const following = next(op,before);
      if (following === undefined) break;
      for (const r of op.defs) dirty.delete(r);
      pc = following;
    }
    if (dirty.size || header !== guard.pc + 1) continue;
    const code = proto.code.slice();
    code[guard.pc] = encodeAd(Opcode.JUMP,0,0);
    const instructions = decodeCodeStream(code,proto.constants.length);
    for (const i of instructions) i.originalPc = ops[at.get(i.pc) ?? -1]?.originalPc ?? i.pc;
    return {...proto,code,instructions};
  }
  return proto;
}

/** A bounded scalar proof can show that a syntactic while never takes
 * its backedge. Keep the exact updates, effects and exit edges; only fold
 * a branch when every feasible first-trip visit agrees on its outcome. */
export function resolveSingleTripWhile(proto: Prototype): Prototype {
  const ops = proto.instructions;
  if (proto.locals.length || proto.feedback.length || ops.length > 4096 ||
      !ops.some(i => i.opcode === Opcode.JUMPBACK)) return proto;
  const cfg = buildControlFlowGraph(proto);
  const dom = computeDominators(cfg);
  const byPc = new Map(ops.map((i, ix) => [i.pc, ix]));
  const captures = new Set(ops.flatMap(i => i.capture?.type === CaptureType.REF ? [i.capture.source] : []));
  const pinned = new Set<number>();
  for (const i of ops) if (i.jumpTarget !== undefined &&
      (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)) {
    for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
  }
  for (const loop of findNaturalLoops(cfg, dom)) {
    if (loop.kind !== "while" || loop.blocks.length > 16) continue;
    const members = new Set(loop.blocks), head = cfg.blocks[loop.header]!;
    if (head.startPc === ops[0]?.pc) continue;
    const entries = loop.blocks.flatMap(id => cfg.blocks[id]!.predecessors.filter(
      p => !members.has(p) && !cfg.blocks[p]!.unreachable).map(p => [id,p]));
    if (entries.length !== 1 || entries[0]![0] !== head.id) continue;
    const from = cfg.blocks[entries[0]![1]!]!;
    const last = from.instructions.at(-1)!;
    if (from.successors.length !== 1 || last.opcode === Opcode.FORNLOOP || last.opcode === Opcode.FORGLOOP ||
        last.opcode === Opcode.FORNPREP || pinned.has(last.pc)) continue;
    // Use only literal initializers in this unique predecessor. Do not
    // assume initial values for uninitialized or captured stack slots.
    const initializers: DecodedInstruction[] = [];
    for (const op of from.instructions.slice(-12).reverse()) {
      if (pinned.has(op.pc) || !(op.opcode === Opcode.LOADN || op.opcode === Opcode.LOADK ||
          op.opcode === Opcode.LOADNIL || op.opcode === Opcode.MOVE ||
          op.opcode === Opcode.NOP || op === last && unconditional(op))) break;
      initializers.push(op);
    }
    const initial: Facts = new Map();
    for (const op of initializers.reverse()) transfer(op, initial, proto, captures);
    if (!initial.size) continue;
    const work = [{pc:head.startPc, state:initial, truth:new Map<number,boolean>(), visit:new Set<number>()}];
    const decisions = new Map<number, boolean | undefined>();
    let safe = true, budget = 192;
    for (let n=0; safe && n<work.length; n++) {
      let {pc,state,truth,visit} = work[n]!;
      while (members.has(cfg.blockOfPc.get(pc) ?? -1)) {
        if (--budget < 0 || visit.has(pc) || pinned.has(pc)) {safe=false;break;}
        const at = byPc.get(pc)!;
        const op = ops[at]!;
        const test = op.opcode === Opcode.JUMPIF || op.opcode === Opcode.JUMPIFNOT;
        const truthy = truth.get(op.a);
        const decision = branchOf(op, state, proto) ??
          (test && truthy !== undefined ? truthy === (op.opcode === Opcode.JUMPIF) : undefined);
        if (op.jumpTarget !== undefined && !unconditional(op)) {
          decisions.set(pc, !decisions.has(pc) || decisions.get(pc) === decision ? decision : undefined);
        }
        // This proof is limited to scalar, control-only paths. Do not
        // cross any call, capture mutation, stack protocol or heap effect.
        const addBase = state.get(op.b);
        const addConstant = op.opcode === Opcode.ADDK ? constant(proto.constants[op.c]) : unknown;
        const immediateSum = typeof addBase === "number" && typeof addConstant === "number"
          ? addBase + addConstant : undefined;
        if (!isInert(op.opcode) && immediateSum === undefined && resultOf(op,state,proto) === unknown &&
            !(op.jumpTarget !== undefined && decision !== undefined)) { safe=false; break; }
        if (op.opcode === Opcode.CAPTURE || op.opcode === Opcode.CLOSEUPVALS) {safe=false;break;}
        const copiedTruth = op.opcode === Opcode.MOVE ? truth.get(op.b) : undefined;
        for (const r of op.defs) truth.delete(r);
        if (copiedTruth !== undefined) truth.set(op.a,copiedTruth);
        transfer(op,state,proto,captures);
        if (immediateSum !== undefined) state.set(op.a,immediateSum);
        const edges = successors(op,ops[at+1]?.pc,decision);
        if (!edges.length) break;
        visit.add(pc);
        if (edges.length > 1) {
          const alternate = new Map(truth);
          if (test) {
            alternate.set(op.a,op.opcode===Opcode.JUMPIF);
            truth.set(op.a,op.opcode===Opcode.JUMPIFNOT);
          }
          work.push({pc:edges[1]!,state:new Map(state),truth:alternate,visit:new Set(visit)});
        }
        pc=edges[0]!;
      }
    }
    if (!safe) continue;
    const code = proto.code.slice();
    let changed = false;
    for (const [pc,taken] of decisions) {
      if (taken === undefined) continue;
      const insn = ops[byPc.get(pc)!]!;
      const dest = taken ? insn.jumpTarget! : pc + insn.width;
      const offset = dest-pc-1;
      if (offset < -32768 || offset > 32767) continue;
      code[pc] = encodeAd(Opcode.JUMP,0,offset);
      if (insn.width === 2) code[pc+1] = encodeAbc(Opcode.NOP,0,0,0);
      changed = true;
    }
    if (!changed) continue;
    const instructions = decodeCodeStream(code,proto.constants.length);
    for (const i of instructions) i.originalPc = ops[byPc.get(i.pc) ?? -1]?.originalPc ??
      (byPc.has(i.pc) ? i.pc : undefined);
    return {...proto,code,instructions};
  }
  return proto;
}

/** A cyclic dispatcher can enter either at the shared field read or
 * after an identical read on an incoming edge. Redirect the copied read,
 * not the edge before it, so each execution still reads the field once. */
export function shareCopiedCycleEntryLookup(proto: Prototype, arithmeticOnly = false): Prototype {
  const ops = proto.instructions;
  if (proto.locals.length || proto.feedback.length || ops.length > 4096 ||
      !ops.some(i => i.jumpTarget !== undefined && i.jumpTarget < i.pc)) return proto;
  const cfg = buildControlFlowGraph(proto);
  const pinned = new Set<number>();
  for (const i of ops) if (i.jumpTarget !== undefined &&
      (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)) {
    for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
  }
  for (const component of findCyclicComponents(cfg)) {
    const inside = new Set(component);
    const outside = (id: number) => cfg.blocks[id]!.predecessors.filter(parent =>
      !inside.has(parent) && !cfg.blocks[parent]!.unreachable);
    const entries = component.filter(id => outside(id).length > 0);
    if (entries.length !== 2) continue;
    for (const landing of entries) {
      const body = entries.find(id => id !== landing)!;
      const block = cfg.blocks[landing]!;
      const lookup = block.instructions[0];
      const packet = block.instructions;
      const exactLookup = lookup?.opcode === Opcode.GETTABLEKS && packet.length === 1;
      const exactRefresh = lookup?.opcode === Opcode.GETTABLE && packet.length === 3 &&
        packet[1]?.opcode === Opcode.GETTABLEKS && packet[1].b === lookup.a && packet[2]?.opcode === Opcode.MOVE;
      const number = packet[1]?.constantIndex;
      const exactArithmetic = lookup?.opcode === Opcode.GETTABLE && packet.length === 3 &&
        packet[1]?.opcode === Opcode.LOADK && number!==undefined && proto.constants[number]?.kind==="number" &&
        packet[2]?.opcode === Opcode.MINUS && packet[2].b===packet[1].a;
      const isPinned = (i: DecodedInstruction) => pinned.has(i.pc) || i.width===2 && pinned.has(i.pc+1);
      if ((arithmeticOnly ? !exactArithmetic : !exactLookup && !exactRefresh) || packet.some(isPinned) ||
          block.successors.length !== 1 || block.successors[0] !== body) continue;
      const copies: Array<[DecodedInstruction, number]> = [];
      const parents = outside(body);
      for (const id of parents) {
        const before = cfg.blocks[id]!;
        const jump = before.instructions.at(-1);
        const end = before.instructions.length -
          (jump?.opcode === Opcode.JUMP || (!arithmeticOnly && jump?.opcode === Opcode.JUMPX) ? 1 : 0);
        const copy = before.instructions.slice(Math.max(0,end-packet.length),end);
        const candidate = copy[0];
        if (before.successors.length !== 1 || !candidate || copy.length !== packet.length ||
            copy.some((op,i) => op.rawWord !== packet[i]!.rawWord || op.aux !== packet[i]!.aux || isPinned(op))) break;
        const delta = lookup!.pc - candidate.pc - 1;
        if (delta < -32768 || delta > 32767) break;
        copies.push([candidate, delta]);
      }
      if (copies.length !== parents.length) continue;
      const code = proto.code.slice();
      for (const [copy, delta] of copies) {
        code[copy.pc] = encodeAd(Opcode.JUMP, 0, delta);
        if (copy.width===2) code[copy.pc + 1] = encodeAbc(Opcode.NOP, 0, 0, 0);
      }
      const instructions = decodeCodeStream(code, proto.constants.length);
      const original = new Map(ops.map(i => [i.pc, i.originalPc ?? i.pc]));
      for (const i of instructions) i.originalPc = original.get(i.pc) ?? i.pc;
      return {...proto, code, instructions};
    }
  }
  return proto;
}

/** A peeled comparison may enter a remainder loop through an identical
 * subtraction that falls through to its common body. The latch's copy
 * already serves the other entry. Share the operation, not either guard. */
export function shareCopiedSubtractionEntry(proto: Prototype): Prototype {
  const ops = proto.instructions;
  if (proto.locals.length || proto.feedback.length || ops.length > 4096 ||
      !ops.some(i => i.opcode === Opcode.SUB) ||
      !ops.some(i => i.opcode === Opcode.JUMP && i.jumpTarget !== undefined && i.jumpTarget < i.pc)) return proto;
  const cfg = buildControlFlowGraph(proto);
  const pinned = new Set<number>();
  for (const i of ops) if (i.jumpTarget !== undefined &&
      (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)) {
    for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
  }
  for (const body of cfg.blocks) {
    const parents = body.predecessors.map(id => cfg.blocks[id]!).filter(b => !b.unreachable);
    if (body.unreachable || parents.length !== 2) continue;
    const early = parents.find(b => b.startPc < body.startPc && b.instructions.length === 1 &&
      b.instructions[0]?.opcode === Opcode.SUB && b.instructions[0].pc + 1 === body.startPc);
    const late = parents.find(b => b.startPc > body.startPc && b.instructions.length === 2 &&
      b.instructions[0]?.opcode === Opcode.SUB && b.instructions[1]?.opcode === Opcode.JUMP);
    if (!early || !late || early.successors.length !== 1 || late.successors.length !== 1 ||
        late.predecessors.filter(id => !cfg.blocks[id]!.unreachable).length < 2) continue;
    const copy = early.instructions[0]!, operation = late.instructions[0]!;
    if (copy.rawWord !== operation.rawWord || [...early.instructions, ...late.instructions].some(i => pinned.has(i.pc))) continue;
    // Prove a local route from the body to the latch without traversing
    // enclosing backedges: they could make unrelated copies look cyclic.
    const reached = new Set<number>(), pending = [body.id];
    while (pending.length && reached.size < 128 && !reached.has(late.id)) {
      const id = pending.pop()!;
      if (reached.has(id)) continue;
      reached.add(id);
      for (const next of cfg.blocks[id]!.successors) {
        if (next > id && next <= late.id && !cfg.blocks[next]!.unreachable) pending.push(next);
      }
    }
    if (!reached.has(late.id)) continue;
    const delta = operation.pc - copy.pc - 1;
    if (delta < -32768 || delta > 32767) continue;
    const code = proto.code.slice();
    code[copy.pc] = encodeAd(Opcode.JUMP, 0, delta);
    const instructions = decodeCodeStream(code, proto.constants.length);
    for (const [index, i] of instructions.entries()) i.originalPc = ops[index]!.originalPc ?? i.pc;
    return {...proto, code, instructions};
  }
  return proto;
}

function normalizeCopiedShortCircuit(proto:Prototype,prototypes:readonly Prototype[]):Prototype {
  const candidates=new Set<string>();
  let twin=false;
  for(const [at,test] of proto.instructions.entries()){
    const literal=proto.instructions[at-1];
    if(test.opcode!==Opcode.JUMPIFLT||literal?.opcode!==Opcode.LOADN||literal.a!==test.a)continue;
    const key=[literal.rawWord,test.aux].join(":");
    if(candidates.has(key)){twin=true;break;}
    candidates.add(key);
  }
  if(!twin)return proto;
  const truth=foldRepeatedTruthEdges(proto);
  const first=truth===proto?proto:normalizePrototype(layoutControlFlow(truth),prototypes);
  const scalar=shareCyclicScalarEntries(first);
  const second=scalar===first?first:normalizePrototype(layoutControlFlow(scalar),prototypes);
  const joined=shareCopiedShortCircuitEntry(second);
  // Avoid emitting unrelated changes if there is no matched pair.
  return joined===second?proto:normalizePrototype(layoutControlFlow(joined),prototypes);
}

function foldRepeatedTruthEdges(proto:Prototype):Prototype {
  const ops = proto.instructions;
  if (proto.locals.length||proto.feedback.length||ops.length>4096||!ops.some(i=>i.opcode===Opcode.JUMPBACK)) return proto;
  const cfg=buildControlFlowGraph(proto);
  const refs=new Set(ops.flatMap(i=>i.capture?.type===CaptureType.REF?[i.capture.source]:[]));
  const pinned=new Set<number>();
  for(const i of ops)if(i.jumpTarget!==undefined&&(isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT))
    for(let pc=i.pc;pc<=i.jumpTarget;pc++)pinned.add(pc);
  const kind=(i:DecodedInstruction)=>i.opcode===Opcode.JUMPIF||i.opcode===Opcode.JUMPIFNOT;
  let code:Uint32Array|undefined;
  for (const b of cfg.blocks) {
    const test=b.instructions.at(-1)!;
    if(b.unreachable||!kind(test)||refs.has(test.a)||b.instructions.some(i=>pinned.has(i.pc)))continue;
    const parents=b.predecessors.filter(p=>!cfg.blocks[p]!.unreachable);
    if(parents.length!==1||b.id===0||b.instructions.slice(0,-1).some(i=>i.defs.includes(test.a)||
      i.call||i.opcode===Opcode.GETVARARGS||isFastCall(i.opcode)))continue;
    const pred=cfg.blocks[parents[0]!]!, trigger=pred.instructions.at(-1)!;
    if(!kind(trigger)||trigger.a!==test.a||pinned.has(trigger.pc)||
       pred.fallthrough===pred.branch)continue;
    const truth=(pred.branch===b.id)===(trigger.opcode===Opcode.JUMPIF);
    const chosen=truth===(test.opcode===Opcode.JUMPIF)?test.jumpTarget!:test.pc+1;
    const delta=chosen-test.pc-1;
    if(delta<-32768||delta>32767)continue;
    code??=proto.code.slice();
    code[test.pc]=encodeAd(Opcode.JUMP,0,delta);
  }
  if(!code)return proto;
  const instructions=decodeCodeStream(code,proto.constants.length);
  for(const [i,op] of instructions.entries())op.originalPc=ops[i]!.originalPc??op.pc;
  return {...proto,code,instructions};
}

function shareCyclicScalarEntries(proto:Prototype):Prototype {
  const ops=proto.instructions;
  if(proto.locals.length||proto.feedback.length||ops.length>4096||!ops.some(i=>i.opcode===Opcode.JUMPBACK))return proto;
  const cfg=buildControlFlowGraph(proto);
  const pinned=new Set<number>();
  for(const i of ops)if(i.jumpTarget!==undefined&&(isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT))
    for(let pc=i.pc;pc<=i.jumpTarget;pc++)pinned.add(pc);
  for(const component of findCyclicComponents(cfg)){
    const inside=new Set(component);
    const entries=component.filter(id=>cfg.blocks[id]!.predecessors.some(p=>!inside.has(p)&&!cfg.blocks[p]!.unreachable));
    const byKey=new Map<string,DecodedInstruction>();
    for(const id of entries){
      const b=cfg.blocks[id]!,[load,jump]=b.instructions;
      if(!load||(load.opcode!==Opcode.LOADK&&load.opcode!==Opcode.LOADN)||b.successors.length!==1||
        b.instructions.length>2||jump&&jump.opcode!==Opcode.JUMP||pinned.has(load.pc)||jump&&pinned.has(jump.pc))continue;
      const key=[b.successors[0],load.rawWord].join(":");
      const other=byKey.get(key); if(!other){byKey.set(key,load);continue;}
      const delta=other.pc-load.pc-1; if(delta<-32768||delta>32767)continue;
      const code=proto.code.slice();code[load.pc]=encodeAd(Opcode.JUMP,0,delta);
      const instructions=decodeCodeStream(code,proto.constants.length);
      for(const [i,op] of instructions.entries())op.originalPc=ops[i]!.originalPc??op.pc;
      return {...proto,code,instructions};
    }
  }
  return proto;
}

/** Match two short-circuited ordered tests, including both exits of
 * the fallback comparison. A copied literal scratch must be dead at both
 * successors; otherwise the two packets are not the same transition. */
export function shareCopiedShortCircuitEntry(proto:Prototype):Prototype {
  const ops=proto.instructions;
  if(proto.locals.length||proto.feedback.length||ops.length>4096||!ops.some(i=>i.opcode===Opcode.JUMPBACK))return proto;
  const cfg=buildControlFlowGraph(proto);
  const refs=new Set(ops.flatMap(i=>i.capture?.type===CaptureType.REF?[i.capture.source]:[]));
  const pinned=new Set<number>();
  for(const i of ops)if(i.jumpTarget!==undefined&&(isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT))
    for(let pc=i.pc;pc<=i.jumpTarget;pc++)pinned.add(pc);
  const inWindow=(i:DecodedInstruction)=>pinned.has(i.pc)||i.width===2&&pinned.has(i.pc+1);
  const plain=(id:number|undefined)=>{
    for(let i=0;i<8&&id!==undefined;i++){
      const b=cfg.blocks[id]!, only=b.instructions[0]!;
      if(b.instructions.length!==1||!unconditional(only)||only.opcode===Opcode.JUMPBACK||inWindow(only))return id;
      id=b.successors[0];
    }
    return undefined;
  };
  const literal=(i:DecodedInstruction)=>i.opcode===Opcode.LOADN?i.d:i.opcode===Opcode.LOADK?constant(proto.constants[i.d]):unknown;
  const packet=(id:number)=>{
    const head=cfg.blocks[id]!;
    const [first,test]=head.instructions;
    if(head.unreachable||head.instructions.length!==2||!first||test?.opcode!==Opcode.JUMPIFLT||
       test.a!==first.a||typeof literal(first)!=="number"||head.instructions.some(inWindow))return;
    const alternate=plain(head.fallthrough);
    const enter=plain(head.branch);
    if(alternate===undefined||enter===undefined)return;
    const fallback=cfg.blocks[alternate]!, middle=fallback.instructions.slice(0,-1);
    const last=fallback.instructions.at(-1)!;
    if(last.opcode!==Opcode.JUMPIFNOTLT||last.a!==test.a||middle.length<1||middle.length>2||
       fallback.instructions.some(inWindow))return;
    const seed=middle[0]!, move=middle[1], value=literal(seed);
    if(typeof value!=="number"||(move?move.opcode!==Opcode.MOVE||move.a!==last.a||move.b!==seed.a:seed.a!==last.a))return;
    const next=plain(fallback.fallthrough), exit=plain(fallback.branch);
    if(next!==enter||exit===undefined||exit===enter)return;
    return {first,test,seed,move,value,enter,exit,last};
  };
  const indices=new Map(ops.map((op,at)=>[op.pc,at]));
  const deadAt=(id:number,slot:number):boolean=>{
    const work=[cfg.blocks[id]!.startPc],seen=new Set<number>();
    while(work.length){
      const pc=work.pop()!;
      if(seen.has(pc))continue;
      if(seen.size>=128)return false;
      seen.add(pc);
      const at=indices.get(pc),op=at===undefined?undefined:ops[at];
      if(!op||op.uses.includes(slot)||
        (op.call?.argumentCount==="multret"||op.opcode===Opcode.RETURN&&op.b===0)&&slot>=op.a||
        op.opcode===Opcode.SETLIST&&op.c===0&&slot>=op.b||
        op.opcode===Opcode.FASTCALL||op.opcode===Opcode.FASTPCALL)return false;
      if(op.jumpTarget===undefined&&!op.call&&op.opcode!==Opcode.GETVARARGS&&op.defs.includes(slot))continue;
      work.push(...successors(op,ops[at!+1]?.pc));
      if(isFastCall(op.opcode)&&op.jumpTarget!==undefined)work.push(op.jumpTarget);
    }
    return true;
  };
  for(const component of findCyclicComponents(cfg)){
    const inside=new Set(component);
    for(const id of component){
      if(!cfg.blocks[id]!.predecessors.some(p=>inside.has(p)))continue;
      const hot=packet(id);
      if(!hot||hot.move)continue;
      const coldCandidates=cfg.blocks.filter(b=>!inside.has(b.id)&&!b.unreachable&&plain(b.branch)===hot.enter);
      for(const b of coldCandidates){
        const cold=packet(b.id);
        if(!cold||!cold.move||cold.enter!==hot.enter||cold.exit!==hot.exit||
          cold.first.rawWord!==hot.first.rawWord||cold.test.aux!==hot.test.aux||
          cold.last.aux!==hot.last.aux||!Object.is(cold.value,hot.value)||cold.seed.a===cold.last.a||
          cold.seed.a===cold.last.aux||refs.has(cold.seed.a))continue;
        if(!deadAt(hot.enter,cold.seed.a)||!deadAt(hot.exit,cold.seed.a))continue;
        const delta=hot.first.pc-cold.first.pc-1;
        if(delta<-32768||delta>32767)continue;
        const code=proto.code.slice();
        code[cold.first.pc]=encodeAd(Opcode.JUMP,0,delta);
        if(cold.first.width===2)code[cold.first.pc+1]=0;
        const instructions=decodeCodeStream(code,proto.constants.length);
        const original=new Map(ops.map(i=>[i.pc,i.originalPc??i.pc]));
        for(const i of instructions)i.originalPc=original.get(i.pc);
        return {...proto,code,instructions};
      }
    }
  }
  return proto;
}

/** Rejoin cloned ordered predicates while preserving their two edges. */
export function shareCopiedCycleComparison(proto: Prototype): Prototype {
  const ops = proto.instructions;
  const ordered = (i: DecodedInstruction) => i.opcode === Opcode.JUMPIFLT ||
    i.opcode === Opcode.JUMPIFNOTLT || i.opcode === Opcode.JUMPIFLE || i.opcode === Opcode.JUMPIFNOTLE;
  if (proto.locals.length || proto.feedback.length || ops.length > 4096 || !ops.some(ordered)) return proto;
  const cfg = buildControlFlowGraph(proto);
  const pinned = new Set<number>();
  for (const i of ops) if (i.jumpTarget !== undefined &&
      (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)) {
    for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
  }
  const destination = (id: number | undefined) => {
    for (let n = 0; n < 8 && id !== undefined; n++) {
      const block = cfg.blocks[id]!;
      const op = block.instructions[0]!;
      if (block.instructions.length !== 1 || (op.opcode !== Opcode.JUMP && op.opcode !== Opcode.JUMPX) ||
          pinned.has(op.pc)) return id;
      id = block.successors[0];
    }
    return undefined;
  };
  for (const component of findCyclicComponents(cfg)) {
    const inside = new Set(component);
    const entries = component.filter(id => cfg.blocks[id]!.predecessors.some(parent =>
      !inside.has(parent) && !cfg.blocks[parent]!.unreachable)).map(id => cfg.blocks[id]!);
    if (entries.length !== 2) continue;
    const [a,b] = entries.sort((a,b)=>a.startPc-b.startPc);
    const first = a!.instructions[0]!, copy = b!.instructions[0]!;
    if (a!.instructions.length !== 1 || b!.instructions.length !== 1 || !ordered(first) ||
        first.opcode !== copy.opcode || first.a !== copy.a || first.aux !== copy.aux ||
        pinned.has(first.pc) || pinned.has(copy.pc) || pinned.has(copy.pc + 1)) continue;
    const taken = destination(a!.branch), skipped = destination(a!.fallthrough);
    if (taken === undefined || skipped === undefined || taken !== destination(b!.branch) ||
        skipped !== destination(b!.fallthrough)) continue;
    const distance = first.pc - copy.pc - 1;
    if (distance < -32768 || distance > 32767) continue;
    const code = proto.code.slice();
    code[copy.pc] = encodeAd(Opcode.JUMP, 0, distance);
    code[copy.pc + 1] = encodeAbc(Opcode.NOP, 0, 0, 0);
    const instructions = decodeCodeStream(code, proto.constants.length);
    const original = new Map(ops.map(i => [i.pc, i.originalPc ?? i.pc]));
    for (const i of instructions) i.originalPc = original.get(i.pc) ?? i.pc;
    return {...proto, code, instructions};
  }
  return proto;
}

/** A native backedge can reach a header that only reloads the current
 * record and then joins an inner dispatcher. If the inner latch repeats
 * that exact refresh, both targets execute the same VM instructions.
 * Keep the backedge poll and all state writes on their original edges. */
export function shareCopyOfLoopRefresh(proto: Prototype): Prototype {
  const ops = proto.instructions;
  if (proto.locals.length || proto.feedback.length || ops.length > 4096 ||
      !ops.some(op => op.opcode === Opcode.JUMPBACK)) return proto;
  const cfg = buildControlFlowGraph(proto);
  const dom = computeDominators(cfg);
  const pinned = new Set<number>();
  for (const i of ops) if (i.jumpTarget !== undefined &&
      (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)) {
    for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
  }
  const pinnedOp = (i: DecodedInstruction) => pinned.has(i.pc) || i.width === 2 && pinned.has(i.pc + 1);
  let code: Uint32Array | undefined;
  for (const head of cfg.blocks) {
    const [lookup, ...suffix] = head.instructions;
    const into = head.successors[0];
    const inner = into === undefined ? undefined : cfg.blocks[into];
    const shortMove = suffix.length === 1 && suffix[0]?.opcode === Opcode.MOVE;
    const fieldReload = suffix.length >= 1 && suffix.length <= 4 && suffix.every(i =>
      i.opcode === Opcode.GETTABLEKS && i.b === lookup?.a && i.a !== lookup.a);
    if (head.unreachable || lookup?.opcode !== Opcode.GETTABLE ||
        (suffix.length !== 0 && !shortMove && !fieldReload) || head.instructions.some(pinnedOp) ||
        head.successors.length !== 1 || !inner ||
        !dom.dominates(head.id, inner.id)) continue;
    const copies = inner.predecessors.flatMap<{refresh:number;incomingStore:DecodedInstruction|undefined}>(id => {
      const copy = cfg.blocks[id]!;
      const hasStore = copy.instructions[0]?.opcode === Opcode.SETTABLEKS;
      const [fetch, ...tail] = copy.instructions.slice(hasStore ? 1 : 0);
      const jump = tail.pop();
      if (tail.length !== suffix.length || !dom.dominates(inner.id, id) ||
          copy.instructions.some(pinnedOp) || fetch?.rawWord !== lookup.rawWord ||
          tail.some((i,n) => i.rawWord !== suffix[n]!.rawWord || i.aux !== suffix[n]!.aux) ||
          jump?.opcode !== Opcode.JUMP || jump.jumpTarget !== inner.startPc) return [];
      if (hasStore) return [{refresh:fetch.pc, incomingStore:undefined}];
      // The state writes may already join before the copied lookup. In
      // that shape every incoming edge must commit the same state field.
      if (suffix.length !== 0 && !shortMove) return [];
      const writes = copy.predecessors.filter(p => !cfg.blocks[p]!.unreachable).map(p => {
        const pred = cfg.blocks[p]!;
        if (pred.successors.length !== 1) return undefined;
        const tail = pred.instructions.at(-1);
        const store = tail?.opcode === Opcode.JUMP || tail?.opcode === Opcode.JUMPX
          ? pred.instructions.at(-2) : tail;
        return store?.opcode === Opcode.SETTABLEKS && !pinnedOp(store) ? store : undefined;
      });
      const store = writes[0];
      return store && writes.every(op => op?.rawWord === store.rawWord && op.aux === store.aux)
        ? [{refresh:fetch.pc,incomingStore:store}] : [];
    });
    if (copies.length !== 1) continue;
    const {refresh,incomingStore} = copies[0]!;
    for (const id of head.predecessors) {
      const pred = cfg.blocks[id]!;
      const jump = pred.instructions.at(-1), write = pred.instructions.at(-2);
      if (jump?.opcode !== Opcode.JUMPBACK || jump.jumpTarget !== head.startPc ||
          !dom.dominates(inner.id, id) || write?.opcode !== Opcode.SETTABLEKS || pinnedOp(jump) ||
          incomingStore && (write.rawWord !== incomingStore.rawWord || write.aux !== incomingStore.aux)) continue;
      const delta = refresh - jump.pc - 1;
      if (delta < -32768 || delta > 32767) continue;
      code ??= proto.code.slice();
      code[jump.pc] = encodeAd(Opcode.JUMPBACK, jump.a, delta);
    }
  }
  // The outer edge may already execute the record lookup before its
  // jump. In that form redirect only to the identical field-load suffix,
  // not to the beginning of the inner refresh (which would read twice).
  for (const head of cfg.blocks) {
    const fields = head.instructions;
    const innerId = head.successors[0];
    if (head.unreachable || fields.length < 2 || fields.length > 4 ||
        !fields.every(op => op.opcode === Opcode.GETTABLEKS) ||
        head.successors.length !== 1 || innerId === undefined || !dom.dominates(head.id, innerId)) continue;
    const inner = cfg.blocks[innerId]!;
    const copies = inner.predecessors.flatMap(id => {
      const block = cfg.blocks[id]!, ops = block.instructions;
      const last = ops.at(-1);
      if (ops.length !== fields.length + 2 || !dom.dominates(innerId, id) ||
          ops[0]?.opcode !== Opcode.GETTABLE || last?.opcode !== Opcode.JUMP ||
          last.jumpTarget !== inner.startPc ||
          !fields.every((field, i) => field.rawWord === ops[i + 1]!.rawWord &&
            field.aux === ops[i + 1]!.aux)) return [];
      return [block];
    });
    if (copies.length !== 1) continue;
    const copy = copies[0]!;
    const fetch = copy.instructions[0]!, refresh = copy.instructions[1]!.pc;
    for (const id of head.predecessors) {
      const pred = cfg.blocks[id]!, jump = pred.instructions.at(-1);
      if (jump?.opcode !== Opcode.JUMP || jump.jumpTarget !== head.startPc ||
          pred.instructions.at(-2)?.rawWord !== fetch.rawWord || !dom.dominates(innerId, id)) continue;
      const delta = refresh - jump.pc - 1;
      if (delta < -32768 || delta > 32767) continue;
      code ??= proto.code.slice();
      code[jump.pc] = encodeAd(Opcode.JUMP, jump.a, delta);
    }
  }
  if (!code) return proto;
  const instructions = decodeCodeStream(code, proto.constants.length);
  for (const [i, op] of instructions.entries()) op.originalPc = ops[i]!.originalPc ?? ops[i]!.pc;
  return {...proto, code, instructions};
}

/** A split inner loop may enter its ordered pretest through two copies of
 * the same register packet. Share only the comparison, remainder calculation
 * and truth test that lead to the same native destinations; the loop body,
 * iterator steps and exit effects are not moved. */
export function shareCopiedInnerPretests(proto: Prototype): Prototype {
  const ops = proto.instructions;
  if (proto.locals.length || proto.feedback.length || ops.length > 4096 ||
      !ops.some(i => i.opcode === Opcode.FORNLOOP || i.opcode === Opcode.FORGLOOP)) return proto;
  const index = new Map(ops.map((insn, at) => [insn.pc, at]));
  const get = (pc: number | undefined) => pc === undefined ? undefined : ops[index.get(pc) ?? -1];
  const next = (i: DecodedInstruction) => ops[(index.get(i.pc) ?? -2) + 1];
  const pinned = new Set<number>();
  for (const i of ops) {
    if (i.jumpTarget === undefined || !(isFastCall(i.opcode) || i.opcode === Opcode.FINCONSTRUCT ||
        i.opcode === Opcode.LOADB && i.c !== 0)) continue;
    for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
  }
  function plain(pc: number | undefined): DecodedInstruction | undefined {
    for (let n = 0; n < 6; n++) {
      const i = get(pc);
      if (!i || pinned.has(i.pc)) return;
      if (i.opcode === Opcode.JUMP) pc = i.jumpTarget;
      else if (i.opcode === Opcode.NOP) pc = next(i)?.pc;
      else return i;
    }
  }
  const packet = (entry: number | undefined) => {
    const compare = plain(entry);
    if (compare?.opcode !== Opcode.JUMPIFNOTLE || compare.aux === undefined) return;
    const exit = plain(compare.jumpTarget);
    const subtract = plain(next(compare)?.pc);
    if (!exit || subtract?.opcode !== Opcode.SUB || subtract.b !== compare.aux ||
        subtract.c !== compare.a || subtract.a === subtract.b || subtract.a === subtract.c) return;
    const copy = next(subtract), branch = copy && next(copy);
    if (copy?.opcode !== Opcode.MOVE || branch?.opcode !== Opcode.JUMPIFNOT ||
        copy.a !== branch.a || pinned.has(copy.pc) || pinned.has(branch.pc)) return;
    const yes = plain(branch.jumpTarget), no = plain(next(branch)?.pc);
    if (!yes || !no || yes === no || yes === exit || no === exit) return;
    return { compare, subtract, copy, branch, exit, yes, no };
  };
  let cfg: ReturnType<typeof buildControlFlowGraph> | undefined;
  for (const select of ops) {
    if ((select.opcode !== Opcode.JUMPIF && select.opcode !== Opcode.JUMPIFNOT) || pinned.has(select.pc)) continue;
    const a = packet(next(select)?.pc), b = packet(select.jumpTarget);
    if (!a || !b || a.compare === b.compare || a.subtract === b.subtract ||
        a.compare.a !== b.compare.a || a.compare.aux !== b.compare.aux ||
        a.subtract.rawWord !== b.subtract.rawWord || a.copy.rawWord !== b.copy.rawWord ||
        a.branch.a !== b.branch.a || a.exit !== b.exit || a.yes !== b.yes || a.no !== b.no) continue;
    // Choose the copy the actual inner body reenters. Cut the selection
    // and join exit when asking about reachability: the next outer
    // iteration is not evidence of this inner backedge.
    cfg ??= buildControlFlowGraph(proto);
    const id = (i: DecodedInstruction) => cfg!.blockOfPc.get(i.pc);
    const selection = id(select), commonExit = id(a.exit);
    const aHome = id(a.subtract), bHome = id(b.subtract);
    if (selection === undefined || commonExit === undefined || aHome === undefined ||
        bHome === undefined || aHome === bHome || cfg.blocks[selection]?.unreachable) continue;
    const seen = new Set<number>(), pending = [id(a.yes), id(a.no)];
    while (pending.length && seen.size < 640) {
      const current = pending.pop();
      if (current === undefined || current === selection || current === commonExit || seen.has(current)) continue;
      seen.add(current);
      pending.push(...cfg.blocks[current]!.successors);
    }
    if (pending.length || seen.has(aHome) === seen.has(bHome)) continue;
    const keep = seen.has(aHome) ? a : b;
    const distance = keep.compare.pc - select.pc - 1;
    if (distance < -32768 || distance > 32767) continue;
    const code = proto.code.slice();
    code[select.pc] = encodeAd(Opcode.JUMP, 0, distance);
    const instructions = decodeCodeStream(code, proto.constants.length);
    for (const i of instructions) i.originalPc = get(i.pc)?.originalPc ?? i.pc;
    return { ...proto, code, instructions };
  }

  // A pretest can instead be copied ahead of a pure register/guard prefix.
  // Some layouts also keep a third copy at the entry the body actually
  // reuses. Sharing just the two first-entry copies would leave two entries.
  const pretest = (pc: number | undefined) => {
    const compare=plain(pc);
    if(compare?.opcode!==Opcode.JUMPIFNOTLE||compare.aux===undefined)return;
    const exit=plain(compare.jumpTarget), move=plain(next(compare)?.pc);
    if(!exit||move?.opcode!==Opcode.MOVE)return;
    const guard=plain(next(move)?.pc);
    if(guard?.opcode===Opcode.MOVE){
      const common=plain(next(guard)?.pc);
      if(common&&common!==exit)return {compare,exit,move,guard,jump:common,fall:common};
      return;
    }
    if(!guard||(guard.opcode!==Opcode.JUMPIF&&guard.opcode!==Opcode.JUMPIFNOT)||guard.a!==move.a)return;
    const jump=plain(guard.jumpTarget), fall=plain(next(guard)?.pc);
    if(!jump||!fall||jump===fall||jump===exit||fall===exit)return;
    return {compare,exit,move,guard,jump,fall};
  };
  type Pretest=NonNullable<ReturnType<typeof pretest>>;
  const equivalent=(a:Pretest,b:Pretest)=>
    a.compare.a===b.compare.a&&a.compare.aux===b.compare.aux&&a.exit===b.exit&&
    a.move.rawWord===b.move.rawWord&&a.guard.opcode===b.guard.opcode&&
    (a.guard.opcode!==Opcode.MOVE||a.guard.rawWord===b.guard.rawWord)&&a.jump===b.jump&&a.fall===b.fall;
  const copies=ops.filter(i=>i.opcode===Opcode.JUMPIFNOTLE)
    .flatMap(i=>{const p=pretest(i.pc);return p?[p]:[];});
  if(copies.length<3)return proto;
  for(const select of ops){
    if((select.opcode!==Opcode.JUMPIF&&select.opcode!==Opcode.JUMPIFNOT)||pinned.has(select.pc))continue;
    const a=pretest(next(select)?.pc), b=pretest(select.jumpTarget);
    if(!a||!b||a.compare===b.compare||!equivalent(a,b))continue;
    const alternatives=copies.filter(p=>p.compare!==a.compare&&p.compare!==b.compare&&equivalent(a,p));
    if(!alternatives.length)continue;
    cfg??=buildControlFlowGraph(proto);
    const at=(i:DecodedInstruction)=>cfg!.blockOfPc.get(i.pc);
    const sel=at(select), exit=at(a.exit), left=at(a.compare), right=at(b.compare);
    if(sel===undefined||exit===undefined||left===undefined||right===undefined||cfg.blocks[sel]?.unreachable)continue;
    const seen=new Set<number>(), pending=[at(a.jump),at(a.fall)];
    while(pending.length&&seen.size<640){
      const id=pending.pop();
      if(id===undefined||id===sel||id===exit||seen.has(id))continue;
      seen.add(id);
      pending.push(...cfg.blocks[id]!.successors);
    }
    if(pending.length||seen.has(left)||seen.has(right))continue;
    const reached=alternatives.filter(p=>{
      const id=at(p.compare);
      if(id===undefined||!seen.has(id))return false;
      const block=cfg!.blocks[id]!;
      if(block.startPc===p.compare.pc)return true;
      if(p.guard.opcode!==Opcode.MOVE||block.instructions.length!==3||block.instructions[2]!==p.compare)return false;
      const [one,add]=block.instructions;
      const value=one&&resultOf(one,new Map(),proto);
      // Branch directly to the comparison on the first trip, not to the
      // increment that remains the repeated path's entry.
      return value===1&&add?.opcode===Opcode.ADD&&add.a===p.compare.a&&
        add.b===p.compare.a&&add.c===one?.a&&one.a!==add.a;
    });
    if(reached.length!==1)continue;
    const keep=reached[0]!.compare;
    const sources=a.guard.opcode===Opcode.MOVE?[a.compare,b.compare]:[select];
    if(sources.some(i=>keep.pc-i.pc-1< -32768||keep.pc-i.pc-1>32767))continue;
    const code=proto.code.slice();
    for(const i of sources){
      code[i.pc]=encodeAd(Opcode.JUMP,0,keep.pc-i.pc-1);
      if(i.width===2)code[i.pc+1]=encodeAbc(Opcode.NOP,0,0,0);
    }
    const instructions=decodeCodeStream(code,proto.constants.length);
    for(const i of instructions)i.originalPc=get(i.pc)?.originalPc??i.pc;
    return {...proto,code,instructions};
  }
  return proto;
}

/** A peeled first counter trip may create a closure unconditionally because
 * its first equality test is known true. Rejoin only the exact captured body
 * packet; both the native poll and subsequent mutable tests stay in place. */
export function restorePeeledCapturedWhileEntry(proto:Prototype, children:readonly Prototype[]):Prototype {
  if(proto.locals.length||proto.feedback.length||!proto.instructions.some(i=>i.opcode===Opcode.JUMPBACK))return proto;
  const ops=proto.instructions, targets=new Set(ops.flatMap(i=>i.jumpTarget===undefined?[]:[i.jumpTarget]));
  const windows=ops.flatMap(i=>i.jumpTarget!==undefined&&
    (isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT)
    ? [[i.pc,i.jumpTarget] as const] : []);
  const byPc=new Map(ops.map(i=>[i.pc,i.originalPc??i.pc]));
  const scalar=(i:DecodedInstruction|undefined)=>{
    if(i?.opcode===Opcode.LOADN)return i.d;
    if(i?.opcode!==Opcode.LOADK&&i?.opcode!==Opcode.LOADKX)return;
    const v=proto.constants[i.constantIndex??-1];
    return v?.kind==="number"&&Number.isSafeInteger(v.value)?v.value:undefined;
  };
  const sameOp=(a:DecodedInstruction|undefined,b:DecodedInstruction|undefined)=>
    a!==undefined&&b!==undefined&&a.rawWord===b.rawWord&&a.aux===b.aux;
  let words:Uint32Array|undefined;
  for(let n=2;n+18<ops.length;n++){
    const [select,delta,advance,snapshot,make]=ops.slice(n,n+5), seed=ops[n-2],placeholder=ops[n-1];
    if(!select||!delta||!advance||!snapshot||!make||!seed||!placeholder||
       (select.opcode!==Opcode.JUMPIF&&select.opcode!==Opcode.JUMPIFNOT)||
       targets.has(select.pc)||targets.has(placeholder.pc)||windows.some(([a,b])=>a<=select.pc&&select.pc<=b)||
       advance.opcode!==Opcode.ADD||advance.a!==advance.b||advance.a!==seed.a||
       advance.c!==delta.a||delta.a===seed.a||snapshot.opcode!==Opcode.MOVE||
       snapshot.b!==seed.a||snapshot.a===seed.a||snapshot.a===delta.a||make.opcode!==Opcode.NEWCLOSURE||
       placeholder.a!==make.a||make.a===seed.a||make.a===delta.a||make.a===snapshot.a||!([Opcode.LOADK,Opcode.LOADKX,Opcode.LOADNIL,Opcode.LOADB].includes(placeholder.opcode))||
       placeholder.jumpTarget!==undefined)continue;
    const first=scalar(seed),step=scalar(delta),count=children[proto.childProtoIds[make.d]??-1]?.numUpvalues;
    if(first===undefined||step===undefined||!Number.isSafeInteger(first+step)||count===undefined||count<1||count>4)continue;
    const setup=ops.slice(n+5,n+5+count),test=ops[n+5+count],poll=ops[n+6+count],idx=n+7+count;
    const [d,a,s,limit,guard,longMake]=ops.slice(idx,idx+6);
    if(setup.length!==count||setup.some(i=>i.opcode!==Opcode.CAPTURE)||
       !setup.some(i=>i.capture?.type===CaptureType.REF&&i.capture.source===seed.a)||
       !setup.some(i=>i.capture?.type===CaptureType.VAL&&i.capture.source===snapshot.a)||
       !test||!poll||!d||!a||!s||!limit||!guard||!longMake||
       select.jumpTarget!==d.pc||poll.opcode!==Opcode.JUMPBACK||poll.jumpTarget!==d.pc||
       !sameOp(delta,d)||!sameOp(advance,a)||!sameOp(snapshot,s)||!sameOp(delta,limit)||
       scalar(limit)!==first+step||
       guard.opcode!==Opcode.JUMPIFNOTEQ||guard.a!==snapshot.a||guard.aux!==limit.a||
       !sameOp(make,longMake)||!setup.every((i,j)=>sameOp(i,ops[idx+6+j])))continue;
    const canonical=ops[idx+6+count], back=ops[idx+7+count];
    if(!canonical||!back||test.opcode!==Opcode.JUMPIFLE||
       canonical.opcode!==test.opcode||canonical.a!==test.a||canonical.aux!==test.aux||
       test.aux!==seed.a||test.jumpTarget===undefined||canonical.jumpTarget!==test.jumpTarget||
       guard.jumpTarget!==canonical.pc||back.opcode!==Opcode.JUMP||back.jumpTarget!==poll.pc)continue;
    const offset=d.pc-select.pc-1;
    if(offset<-32768||offset>32767)continue;
    words??=proto.code.slice(); words[select.pc]=encodeAd(Opcode.JUMP,0,offset);
  }
  if(!words)return proto;
  const instructions=decodeCodeStream(words,proto.constants.length);
  for(const i of instructions)i.originalPc=byPc.get(i.pc)??i.pc;
  return {...proto,code:words,instructions};
}

/** A compiler-proven false first test may be emitted as a separate peeled
 * entry. Reuse the native cyclic entry only when both entry packets increment
 * the same known number and reach the same false materialization. The extra
 * threshold load must be private to the cyclic test. */
export function restoreFirstCapturedRepeatGuard(proto:Prototype):Prototype {
  if(proto.locals.length || proto.feedback.length ||
     !proto.instructions.some(i=>i.opcode===Opcode.JUMPBACK)) return proto;
  const ops=proto.instructions;
  const refs=new Set(ops.flatMap(i=>i.capture?.type===CaptureType.REF?[i.capture.source]:[]));
  const targets=new Set(ops.flatMap(i=>i.jumpTarget===undefined?[]:[i.jumpTarget]));
  const shortWindows=ops.flatMap(i=>i.jumpTarget!==undefined &&
    (isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT)
    ? [[i.pc,i.jumpTarget] as const] : []);
  const number=(i:DecodedInstruction|undefined):number|undefined=>{
    if(i?.opcode===Opcode.LOADN)return i.d;
    if(i?.opcode!==Opcode.LOADK && i?.opcode!==Opcode.LOADKX)return;
    const k=proto.constants[i.constantIndex??-1];
    if(k?.kind==="number"&&Number.isSafeInteger(k.value))return k.value;
  };
  let code:Uint32Array|undefined, cfg:ReturnType<typeof buildControlFlowGraph>|undefined;
  let live:ReturnType<typeof computeLiveness>|undefined;
  for(let at=1;at+15<ops.length;at++){
    const [select,shortStep,shortAdd,skip,loopStep,loopAdd,threshold,test,
      no,yes,closure,cap,store,exit,back,after]=ops.slice(at,at+16);
    if(!select||!shortStep||!shortAdd||!skip||!loopStep||!loopAdd||!threshold||!test||
       !no||!yes||!closure||!cap||!store||!exit||!back||!after)continue;
    const seed=ops[at-1]!, first=number(seed), increment=number(shortStep), limit=number(threshold);
    if((select.opcode!==Opcode.JUMPIF&&select.opcode!==Opcode.JUMPIFNOT)||
       targets.has(select.pc)||shortWindows.some(([lo,hi])=>lo<=select.pc&&select.pc<=hi)||
       select.jumpTarget!==loopStep.pc||
       first===undefined||increment===undefined||limit===undefined||
       !Number.isSafeInteger(first+increment)||first+increment>=limit||
       number(loopStep)!==increment||shortStep.a!==loopStep.a||
       shortAdd.opcode!==Opcode.ADD||loopAdd.opcode!==Opcode.ADD||
       shortAdd.a!==seed.a||shortAdd.b!==seed.a||shortAdd.c!==shortStep.a||
       loopAdd.rawWord!==shortAdd.rawWord||shortStep.a===seed.a||
       skip.opcode!==Opcode.JUMP||skip.jumpTarget!==no.pc||
       test.opcode!==Opcode.JUMPIFLE||test.a!==threshold.a||test.aux!==seed.a||
       threshold.a===seed.a||test.jumpTarget!==yes.pc||
       no.opcode!==Opcode.LOADB||no.b!==0||no.jumpTarget!==closure.pc||
       yes.opcode!==Opcode.LOADB||yes.b!==1||yes.c!==0||yes.a!==no.a||
       closure.opcode!==Opcode.NEWCLOSURE||cap.capture?.type!==CaptureType.VAL||cap.capture.source!==no.a||
       store.opcode!==Opcode.SETTABLE||store.a!==closure.a||store.c!==seed.a||
       exit.opcode!==Opcode.JUMPIF||exit.a!==no.a||exit.jumpTarget!==after.pc||
       back.opcode!==Opcode.JUMPBACK||back.jumpTarget!==loopStep.pc||
       refs.has(seed.a)||refs.has(threshold.a)||refs.has(shortStep.a))continue;
    cfg??=buildControlFlowGraph(proto);
    const falseBlock=cfg.blockOfPc.get(no.pc);
    if(falseBlock===undefined||cfg.blocks[falseBlock]?.startPc!==no.pc)continue;
    live??=computeLiveness(cfg);
    if(live.liveIn[falseBlock]?.has(threshold.a))continue;
    const offset=loopStep.pc-select.pc-1;
    if(offset<-32768||offset>32767)continue;
    code??=proto.code.slice(); code[select.pc]=encodeAd(Opcode.JUMP,0,offset);
  }
  if(!code)return proto;
  const source=new Map(ops.map(i=>[i.pc,i.originalPc??i.pc]));
  const instructions=decodeCodeStream(code,proto.constants.length);
  for(const i of instructions)i.originalPc=source.get(i.pc)??i.pc;
  return {...proto,code,instructions};
}

/** An optimized break from a numeric loop can bypass a surrounding
 * repeat test when it just wrote the repeat flag. Recover the shared test
 * only on that known edge; keep the manufacturer's real loop transfer. */
export function restoreKnownRepeatBreakTest(proto:Prototype):Prototype {
  if(proto.locals.length || proto.feedback.length || !proto.instructions.some(i=>i.opcode===Opcode.FORNPREP))return proto;
  const ops=proto.instructions, byPc=new Map(ops.map((i,n)=>[i.pc,n]));
  const touched=new Set<number>();
  for(const i of ops) {
    if(i.jumpTarget!==undefined && (isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT))
      for(let pc=i.pc;pc<=i.jumpTarget;pc++)touched.add(pc);
  }
  const ordinary=(pc:number|undefined):number|undefined=>{
    const seen=new Set<number>();
    for(let n=0;n<6 && pc!==undefined && !seen.has(pc);n++){
      seen.add(pc);
      const at=byPc.get(pc), insn=at===undefined ? undefined : ops[at];
      if(!insn || touched.has(pc) || insn.opcode===Opcode.JUMPBACK || insn.opcode===Opcode.JUMPX)return;
      if(insn.opcode===Opcode.JUMP){pc=insn.jumpTarget;continue;}
      if(insn.opcode===Opcode.NOP){pc=ops[at!+1]?.pc;continue;}
      return pc;
    }
    return undefined;
  };
  const explicit=new Set(ops.flatMap(i=>i.jumpTarget===undefined?[]:[i.jumpTarget]));
  const refs=new Set(ops.flatMap(i=>i.capture?.type===CaptureType.REF?[i.capture.source]:[]));
  let code:Uint32Array|undefined;
  for(const [at,step] of ops.entries()){
    if(step.opcode!==Opcode.FORNLOOP || step.jumpTarget===undefined)continue;
    const guardPc=ordinary(ops[at+1]?.pc);
    if(guardPc===undefined)continue;
    const guard=ops[byPc.get(guardPc)!]!, guardAt=byPc.get(guardPc)!;
    if(guard.opcode!==Opcode.JUMPIFNOT || refs.has(guard.a) || guard.jumpTarget===undefined)continue;
    const target=ordinary(guard.jumpTarget), exit=ordinary(ops[guardAt+1]?.pc);
    if(target===undefined || exit===undefined || target===exit || target>=step.jumpTarget)continue;
    const preps=ops.filter(i=>i.opcode===Opcode.FORNPREP && i.a===step.a && ordinary(i.jumpTarget)===guardPc);
    if(preps.length!==1 || preps[0]!.pc>=step.jumpTarget || at-byPc.get(step.jumpTarget)!>96)continue;
    for(let index=byPc.get(step.jumpTarget)!+1;index<at;index++){
      const edge=ops[index]!, reset=ops[index-1]!;
      if(edge.opcode!==Opcode.JUMP || edge.jumpTarget!==target ||
         explicit.has(edge.pc) || touched.has(reset.pc)||touched.has(edge.pc) ||
         reset.a!==guard.a || (reset.opcode!==Opcode.LOADNIL &&
           (reset.opcode!==Opcode.LOADB || reset.b!==0 || reset.c!==0)))continue;
      const offset=guardPc-edge.pc-1;
      if(offset< -32768 || offset>32767)continue;
      code??=proto.code.slice();code[edge.pc]=encodeAd(Opcode.JUMP,0,offset);
    }
  }
  if(!code)return proto;
  const instructions=decodeCodeStream(code,proto.constants.length);
  for(const i of instructions)i.originalPc=ops[byPc.get(i.pc)!]?.originalPc??i.pc;
  return {...proto,code,instructions};
}

/** Skip an already-known initial comparison only on its external entry
 * edge. The mutable backedge test and its interrupting jump still run. */
export function threadFirstNumericComparison(proto: Prototype): Prototype {
  if(proto.locals.length || proto.feedback.length || !proto.instructions.some(i=>i.opcode===Opcode.JUMPBACK)) return proto;
  const cfg=buildControlFlowGraph(proto), cycles=findCyclicBlocks(cfg);
  const protectedPcs=new Set<number>();
  for(const i of proto.instructions) if(i.jumpTarget!==undefined &&
      (isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT))
    for(let pc=i.pc;pc<=i.jumpTarget;pc++) protectedPcs.add(pc);
  const comparison=new Set([Opcode.JUMPIFLE,Opcode.JUMPIFLT,Opcode.JUMPIFNOTLE,Opcode.JUMPIFNOTLT]);
  let facts: Map<number,Facts>|undefined, code: Uint32Array|undefined;
  for(const b of cfg.blocks) {
    const test=b.instructions[0]!;
    if(b.unreachable || !cycles.has(b.id) || b.instructions.length!==1 ||
       !comparison.has(test.opcode)||protectedPcs.has(test.pc) ||
       !b.predecessors.some(id=>cfg.blocks[id]!.instructions.at(-1)?.opcode===Opcode.JUMPBACK)) continue;
    for(const id of b.predecessors) {
      const source=cfg.blocks[id]!, from=source.instructions.at(-1);
      if(source.unreachable || cycles.has(id) || !from || from.jumpTarget!==test.pc ||
         (from.opcode!==Opcode.JUMP && from.opcode!==Opcode.JUMPIF && from.opcode!==Opcode.JUMPIFNOT) ||
         protectedPcs.has(from.pc)) continue;
      facts??=constantsAt(proto,undefined,true);
      const inputs=facts.get(from.pc);
      if(!inputs) continue;
      const decision=branchOf(test,inputs,proto);
      if(decision===undefined) continue;
      let selected=decision?b.branch:b.fallthrough;
      for(let n=0;n<5 && selected!==undefined;n++) {
        const adapter=cfg.blocks[selected]!;
        if(adapter.successors.length!==1 || !adapter.instructions.every(i=>
          !protectedPcs.has(i.pc) && (i.opcode===Opcode.NOP||i.opcode===Opcode.JUMP))) break;
        selected=adapter.successors[0];
      }
      if(selected===undefined || selected===b.id || !cycles.has(selected)) continue;
      const target=cfg.blocks[selected]!.startPc, offset=target-from.pc-1;
      if(offset< -32768 || offset>32767 || protectedPcs.has(target)) continue;
      code??=proto.code.slice();
      code[from.pc]=encodeAd(from.opcode,from.a,offset);
    }
  }
  if(!code) return proto;
  const source=new Map(proto.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
  const instructions=decodeCodeStream(code,proto.constants.length);
  for(const i of instructions) i.originalPc=source.get(i.pc)??i.pc;
  return {...proto,code,instructions};
}

/** Keep each branch's scalar initialization but join an exact first
 * table field and capture packet. Later iterations can then share the
 * capture that is still open across the common continuation. */
export function shareInitialCapturedTableCell(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length ||
      !proto.instructions.some((i, n) => i.opcode === Opcode.NEWTABLE &&
        proto.instructions[n + 2]?.opcode === Opcode.NEWCLOSURE)) return proto;
  const insns = proto.instructions, index = new Map(insns.map((i, at) => [i.pc, at]));
  const targets = new Set<number>(), pinned = new Set<number>();
  for (const i of insns) {
    if (i.jumpTarget === undefined) continue;
    targets.add(i.jumpTarget);
    if (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)
      for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
  }
  const ordinary = (at: number | undefined): number | undefined => {
    for (let n = 0; at !== undefined && n < 6; n++) {
      const i = insns[at];
      if (!i || pinned.has(i.pc)) return undefined;
      if (i.opcode === Opcode.JUMP) at = index.get(i.jumpTarget!);
      else if (i.opcode === Opcode.NOP) at++;
      else if (i.opcode === Opcode.JUMPBACK || i.opcode === Opcode.JUMPX) return undefined;
      else return at;
    }
    return undefined;
  };
  const groups = new Map<string, DecodedInstruction[]>();
  for (const [at, table] of insns.entries()) {
    const ops = insns.slice(at, at + 5);
    const [, local, create, first, second] = ops;
    if (table.opcode !== Opcode.NEWTABLE || pinned.has(table.pc) ||
        local?.opcode !== Opcode.LOADN || create?.opcode !== Opcode.NEWCLOSURE ||
        first?.capture?.type !== CaptureType.REF || second?.capture?.type !== CaptureType.REF ||
        second.capture.source !== local.a || first.capture.source >= table.a ||
        local.a === table.a || create.a === table.a || create.a === local.a ||
        ops.slice(1).some(i => pinned.has(i.pc) || targets.has(i.pc))) continue;
    const fieldAt = ordinary(at + 5);
    const field = insns[fieldAt ?? -1], update = insns[(fieldAt ?? -2) + 1];
    if (field?.opcode !== Opcode.SETTABLEN || field.a !== create.a || field.b !== table.a ||
        update?.opcode !== Opcode.SUBK || update.a !== first.capture.source || update.b !== update.a ||
        pinned.has(update.pc)) continue;
    const next = ordinary(fieldAt! + 2), close = insns[next ?? -1];
    if (close?.opcode !== Opcode.CLOSEUPVALS || close.a !== local.a || close.a <= first.capture.source) continue;
    const key = [next, ...[...ops, field, update].flatMap(i => [i.rawWord, i.aux])].join(":");
    const group = groups.get(key);
    if (group) group.push(table);
    else groups.set(key, [table]);
  }
  let code: Uint32Array | undefined;
  for (const group of groups.values()) {
    if (group.length < 2 || group.length > 4) continue;
    const base = group[0]!.pc;
    for (const copy of group.slice(1)) {
      const offset = base - copy.pc - 1;
      if (offset < -32768 || offset > 32767) continue;
      code ??= proto.code.slice();
      code[copy.pc] = encodeAd(Opcode.JUMP, 0, offset);
      code[copy.pc + 1] = encodeAbc(Opcode.NOP, 0, 0, 0);
    }
  }
  if (!code) return proto;
  const provenance = new Map(insns.map(i => [i.pc, i.originalPc ?? i.pc]));
  const instructions = decodeCodeStream(code, proto.constants.length);
  for (const i of instructions) i.originalPc = provenance.get(i.pc) ?? i.pc;
  return {...proto, code, instructions};
}

/** A loop can have copied exit tests after different exits. Reuse the
 * exact ordinary guard and its ordered continuations, so reconstruction
 * does not lay out one of the two exit arms inside the loop. */
export function shareInlinedLoopExitGuard(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length ||
      !proto.instructions.some(i => i.opcode === Opcode.IDIVK)) return proto;
  const cfg = buildControlFlowGraph(proto);
  const pinned = new Set<number>();
  for (const i of proto.instructions) if (i.jumpTarget !== undefined &&
      (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT))
    for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
  const plain = (id: number | undefined): number | undefined => {
    const seen = new Set<number>();
    while (id !== undefined && !seen.has(id) && seen.size < 8) {
      const b = cfg.blocks[id]!;
      if (b.instructions.some(i => i.opcode !== Opcode.JUMP && i.opcode !== Opcode.NOP)) return id;
      if (b.successors.length !== 1 || b.instructions.some(i => pinned.has(i.pc))) return undefined;
      seen.add(id);
      id = b.successors[0];
    }
    return undefined;
  };
  const key = (b: (typeof cfg.blocks)[number]): string | undefined => {
    const [div, power, test] = b.instructions;
    if (b.unreachable || b.instructions.length !== 3 || b.instructions.some(i => pinned.has(i.pc)) ||
        div?.opcode !== Opcode.IDIVK || power?.opcode !== Opcode.POWK || power.b !== div.a ||
        test?.opcode !== Opcode.JUMPXEQKN || test.a !== power.a) return undefined;
    const yes = plain(b.branch), no = plain(b.fallthrough);
    return yes === undefined || no === undefined || yes === no ? undefined :
      [div.rawWord, power.rawWord, test.a, test.aux, yes, no].join(":");
  };
  let code: Uint32Array | undefined;
  for (const loop of findNaturalLoops(cfg, computeDominators(cfg))) {
    if (loop.kind !== "while" && loop.kind !== "repeat") continue;
    const guard = cfg.blocks[loop.testBlock ?? loop.header]!;
    const head = guard.successors.find(id => !loop.blocks.includes(id));
    if (head === undefined) continue;
    const normal = cfg.blocks[head]!, expected = key(normal);
    if (!expected) continue;
    for (const id of loop.blocks) {
      if (id === guard.id) continue;
      for (const successor of cfg.blocks[id]!.successors) {
        if (successor === head || loop.blocks.includes(successor)) continue;
        const copy = cfg.blocks[successor]!;
        if (key(copy) !== expected || copy.predecessors.some(p => !loop.blocks.includes(p))) continue;
        const offset = normal.startPc - copy.startPc - 1;
        if (offset < -32768 || offset > 32767) continue;
        code ??= proto.code.slice();
        code.fill(0, copy.startPc, copy.endPc);
        code[copy.startPc] = encodeAd(Opcode.JUMP, 0, offset);
      }
    }
  }
  if (!code) return proto;
  const provenance = new Map(proto.instructions.map(i => [i.pc, i.originalPc ?? i.pc]));
  const instructions = decodeCodeStream(code, proto.constants.length);
  for (const i of instructions) i.originalPc = provenance.get(i.pc) ?? i.pc;
  return {...proto, code, instructions};
}

/** Coalesce a copied MOVE that resumes at the same instruction as a
 * real polling loop entry. Keep every original interruptible edge;
 * only an ordinary duplicate lane is redirected through the header. */
export function sharePollingLoopEntry(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length ||
      !proto.instructions.some(i => i.opcode === Opcode.JUMPBACK)) return proto;
  const cfg = buildControlFlowGraph(proto);
  const pinned = new Set<number>();
  for (const i of proto.instructions) if (i.jumpTarget !== undefined &&
      (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)) {
    for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
  }
  let code: Uint32Array | undefined;
  let dom: ReturnType<typeof computeDominators> | undefined;
  for (const header of cfg.blocks) {
    if (header.unreachable || header.instructions.length !== 1 || header.fallthrough === undefined) continue;
    const first = header.instructions[0]!;
    if (first.opcode !== Opcode.MOVE || pinned.has(first.pc)) continue;
    const join = cfg.blocks[header.fallthrough]!;
    if (join.unreachable || join.predecessors.length !== 2) continue;
    const copy = cfg.blocks[join.predecessors.find(id => id !== header.id)!]!;
    if (copy.unreachable || copy.instructions.length !== 2 || copy.successors.length !== 1) continue;
    const [move, jump] = copy.instructions;
    if (move!.rawWord !== first.rawWord || jump!.opcode !== Opcode.JUMP || copy.branch !== join.id ||
        pinned.has(move!.pc) || pinned.has(jump!.pc)) continue;
    dom ??= computeDominators(cfg);
    if (!dom.dominates(join.id, copy.id) ||
        !header.predecessors.some(id => {
          const b = cfg.blocks[id]!;
          return !b.unreachable && b.branch === header.id && dom!.dominates(join.id, id) &&
            b.instructions.at(-1)?.opcode === Opcode.JUMPBACK;
        })) continue;
    const offset = first.pc - move!.pc - 1;
    if (offset < -32768 || offset > 32767) continue;
    code ??= proto.code.slice();
    code[move!.pc] = encodeAd(Opcode.JUMP, 0, offset);
  }
  if (!code) return proto;
  const instructions = decodeCodeStream(code, proto.constants.length);
  for (const [n, insn] of instructions.entries()) insn.originalPc = proto.instructions[n]!.originalPc ?? insn.pc;
  return {...proto, code, instructions};
}

/** A peeled repeat may copy just its literal scratch load and share the
 * counter update. Only the real backedge target becomes the header;
 * untouched work in either preheader remains on its own route. */
export function shareLiteralCounterEntry(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length || !proto.instructions.some(i => i.opcode === Opcode.JUMPBACK) ||
      !proto.instructions.some(i => i.opcode === Opcode.ADD || i.opcode === Opcode.SUB)) return proto;
  const cfg = buildControlFlowGraph(proto);
  const dom = computeDominators(cfg);
  const pinned = new Set<number>();
  for (const i of proto.instructions) if (i.jumpTarget !== undefined &&
      (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)) {
    for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
  }
  let code: Uint32Array | undefined;
  for (const tail of cfg.blocks) {
    const update = tail.instructions[0];
    if (tail.unreachable || tail.predecessors.length !== 2 ||
        (update?.opcode !== Opcode.ADD && update?.opcode !== Opcode.SUB) ||
        update.a !== update.b || update.a === update.c || pinned.has(update.pc)) continue;
    const predecessors = tail.predecessors.map(id => cfg.blocks[id]!);
    if (predecessors.some(b => b.unreachable || b.successors.length !== 1 ||
        b.successors[0] !== tail.id)) continue;
    const home = predecessors.find(b => b.instructions.length === 2 &&
      b.instructions[1]?.opcode === Opcode.JUMP &&
      b.predecessors.some(id => {
        const block = cfg.blocks[id]!;
        const edge = block.instructions.at(-1);
        return !block.unreachable && dom.dominates(tail.id, id) &&
          edge?.opcode === Opcode.JUMPBACK && edge.jumpTarget === b.startPc;
      }));
    const copy = predecessors.find(b => b !== home && !dom.dominates(tail.id, b.id) &&
      b.fallthrough === tail.id);
    const a = home?.instructions[0], b = copy?.instructions.at(-1);
    if (!a || !b || (a.opcode !== Opcode.LOADK && a.opcode !== Opcode.LOADN) ||
        (a.opcode === Opcode.LOADK && proto.constants[a.d]?.kind !== "number") ||
        a.a !== update.c || a.rawWord !== b.rawWord || pinned.has(a.pc) || pinned.has(b.pc)) continue;
    const offset = a.pc - b.pc - 1;
    if (offset < -32768 || offset > 32767) continue;
    code ??= proto.code.slice();
    code[b.pc] = encodeAd(Opcode.JUMP, 0, offset);
  }
  // The scratch load and the update may both be peeled from the
  // repeat. Re-enter the exact pair at the native backedge target, but
  // never move any path-specific initialization before the pair.
  const packet = (block: (typeof cfg.blocks)[number]) => {
    const jump = block.instructions.at(-1)?.opcode === Opcode.JUMP;
    const end = block.instructions.length - (jump ? 1 : 0);
    const [load, add] = block.instructions.slice(end - 2, end);
    if (!load || !add || (load.opcode !== Opcode.LOADN && load.opcode !== Opcode.LOADK) ||
        (load.opcode === Opcode.LOADK && proto.constants[load.d]?.kind !== "number") ||
        (add.opcode !== Opcode.ADD && add.opcode !== Opcode.SUB) || add.a !== add.b ||
        add.c !== load.a || add.a === load.a || pinned.has(load.pc) || pinned.has(add.pc)) return undefined;
    return {load, add};
  };
  for (const join of cfg.blocks) {
    if (join.unreachable || join.predecessors.length !== 2) continue;
    const incoming = join.predecessors.map(id => cfg.blocks[id]!);
    if (incoming.some(b => b.unreachable || b.successors.length !== 1 || b.successors[0] !== join.id)) continue;
    const canonical = incoming.filter(b => packet(b)?.load.pc === b.startPc && b.predecessors.some(id => {
      const from = cfg.blocks[id]!, edge = from.instructions.at(-1);
      return !from.unreachable && dom.dominates(join.id, id) &&
        edge?.opcode === Opcode.JUMPBACK && edge.jumpTarget === b.startPc;
    }));
    if (canonical.length !== 1) continue;
    const home = canonical[0]!, alternate = incoming.find(b => b !== home)!;
    if (dom.dominates(join.id, alternate.id)) continue;
    const a = packet(home), b = packet(alternate);
    if (!a || !b || a.load.rawWord !== b.load.rawWord || a.add.rawWord !== b.add.rawWord ||
        (code && code[b.load.pc] !== proto.code[b.load.pc])) continue;
    const offset = a.load.pc - b.load.pc - 1;
    if (offset < -32768 || offset > 32767) continue;
    code ??= proto.code.slice();
    code[b.load.pc] = encodeAd(Opcode.JUMP, 0, offset);
  }
  // Some first trips skip only a literal counter comparison. Sharing
  // the full header is safe if the added evaluation chooses the same
  // body, and the scratch bound is overwritten before it can be read.
  const route = (id: number): number | undefined => {
    const seen = new Set<number>();
    while (!seen.has(id) && seen.size < 8) {
      const block = cfg.blocks[id]!;
      if (block.successors.length !== 1 ||
          !block.instructions.every(i => i.opcode === Opcode.JUMP || i.opcode === Opcode.NOP)) return id;
      seen.add(id);
      id = block.successors[0]!;
    }
    return undefined;
  };
  const ref = new Set(proto.instructions.flatMap(i => i.capture?.type === CaptureType.REF ? [i.capture.source] : []));
  for (const head of cfg.blocks) {
    if (head.unreachable || head.instructions.length < 4 || head.instructions.length > 6 ||
        head.fallthrough === undefined || head.branch === undefined) continue;
    const [delta, update] = head.instructions;
    const [bound, cmp] = head.instructions.slice(-2);
    const prefix = head.instructions.slice(0, -2);
    if (!delta || (delta.opcode !== Opcode.LOADK && delta.opcode !== Opcode.LOADN) ||
        update?.opcode !== Opcode.ADD || update.a !== update.b || update.c !== delta.a ||
        update.a === delta.a || !bound || (bound.opcode !== Opcode.LOADK && bound.opcode !== Opcode.LOADN) ||
        bound.a === update.a || ref.has(bound.a) || cmp?.opcode !== Opcode.JUMPIFLE ||
        cmp.a !== bound.a || cmp.aux !== update.a ||
        prefix.slice(2).some(i => i.opcode !== Opcode.LOADK && i.opcode !== Opcode.LOADN &&
          i.opcode !== Opcode.LOADNIL && (i.opcode !== Opcode.LOADB || i.c !== 0)) ||
        prefix.slice(2).some(i => i.a === update.a) || head.instructions.some(i => pinned.has(i.pc))) continue;
    if (!head.predecessors.some(id => {
      const b = cfg.blocks[id]!, i = b.instructions.at(-1);
      return !b.unreachable && b.instructions.length === 1 && i?.opcode === Opcode.JUMPBACK && i.jumpTarget === delta.pc;
    })) continue;
    const body = route(head.fallthrough), exit = route(head.branch);
    if (body === undefined || exit === undefined || body === exit) continue;
    const reachable = new Set<number>(), pending = [body];
    while (pending.length && reachable.size < 96) {
      const id = pending.pop()!;
      if (id === exit || reachable.has(id)) continue;
      reachable.add(id);
      pending.push(...cfg.blocks[id]!.successors);
    }
    if (pending.length || !reachable.has(head.id)) continue;
    const step = resultOf(delta, new Map(), proto), limit = resultOf(bound, new Map(), proto);
    if (typeof step !== "number" || typeof limit !== "number") continue;
    let killed = false;
    for (const i of cfg.blocks[body]!.instructions.slice(0, 8)) {
      if (i.uses.includes(bound.a) || i.call || i.jumpTarget !== undefined || i.capture ||
          i.opcode === Opcode.GETVARARGS || i.opcode === Opcode.RETURN) break;
      if (i.defs.includes(bound.a)) { killed = true; break; }
    }
    if (!killed) continue;
    for (const entry of cfg.blocks) {
      if (entry.unreachable || reachable.has(entry.id) || entry.successors.length !== 1 ||
          route(entry.successors[0]!) !== body) continue;
      let end = entry.instructions.length;
      if (entry.instructions.at(-1)?.opcode === Opcode.JUMP) end--;
      const at = end - prefix.length;
      if (at < 1) continue;
      const slice = entry.instructions.slice(at, end), first = slice[0]!;
      if (slice.some((i, j) => i.rawWord !== prefix[j]!.rawWord || i.aux !== prefix[j]!.aux || pinned.has(i.pc)) ||
          (code && code[first.pc] !== proto.code[first.pc])) continue;
      const init = entry.instructions[at - 1]!;
      if ((init.opcode !== Opcode.LOADN && init.opcode !== Opcode.LOADK) || init.a !== update.a) continue;
      const start = resultOf(init, new Map(), proto);
      if (typeof start !== "number" || !((start + step) < limit)) continue;
      const offset = delta.pc - first.pc - 1;
      if (offset < -32768 || offset > 32767) continue;
      code ??= proto.code.slice();
      code[first.pc] = encodeAd(Opcode.JUMP, 0, offset);
    }
  }
  if (!code) return proto;
  const instructions = decodeCodeStream(code, proto.constants.length);
  for (const [n, i] of instructions.entries()) i.originalPc = proto.instructions[n]!.originalPc ?? i.pc;
  return { ...proto, code, instructions };
}

/** Restore a repeated fresh REF cell's initialization to the loop body
 * when the entry and backedge end in the exact same reset packet. Keep the
 * old cell's close on the backedge so captured identities remain distinct. */
export function shareRefResetRepeat(proto: Prototype, prototypes: readonly Prototype[]): Prototype {
  if (proto.locals.length || proto.feedback.length || !proto.instructions.some(i =>
      i.opcode === Opcode.CLOSEUPVALS) || !proto.instructions.some(i =>
      i.capture?.type === CaptureType.REF)) return proto;
  const cfg = buildControlFlowGraph(proto);
  const dom = computeDominators(cfg);
  const pinned = new Set<number>();
  for (const i of proto.instructions) {
    if (i.jumpTarget !== undefined && (isFastCall(i.opcode) ||
        i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)) {
      for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
    }
  }
  const suffix = (b: (typeof cfg.blocks)[number]) => {
    let end = b.instructions.length;
    if (b.instructions[end - 1]?.opcode === Opcode.JUMP) end--;
    const ops = b.instructions.slice(end - 5, end);
    const [inc, init, make, cap, adjust] = ops;
    if (inc?.opcode !== Opcode.ADDK || inc.a !== inc.b ||
        (init?.opcode !== Opcode.LOADN && init?.opcode !== Opcode.LOADK) ||
        inc.a === init.a || make?.opcode !== Opcode.NEWCLOSURE || make.a === init.a ||
        make.a === inc.a || cap?.capture?.type !== CaptureType.REF || cap.capture.source !== init.a ||
        prototypes[proto.childProtoIds[make.d] ?? -1]?.numUpvalues !== 1 ||
        (adjust?.opcode !== Opcode.SUBK && adjust?.opcode !== Opcode.ADDK) ||
        adjust.a !== init.a || adjust.b !== init.a || ops.some(i => pinned.has(i.pc))) return undefined;
    return { inc, init, ops, before: b.instructions[end - 6] };
  };
  // The copied prefix may instead finish immediately before the common
  // closure. Preserve the preceding CLOSEUPVALS so the next iteration
  // opens a new cell even though both entries now share the same body.
  const beforeSharedClosure = (b: (typeof cfg.blocks)[number], header: (typeof cfg.blocks)[number]) => {
    const [make, cap] = header.instructions;
    if (make?.opcode !== Opcode.NEWCLOSURE || cap?.capture?.type !== CaptureType.REF ||
        prototypes[proto.childProtoIds[make.d] ?? -1]?.numUpvalues !== 1) return undefined;
    const end = b.instructions.length - (b.instructions.at(-1)?.opcode === Opcode.JUMP ? 1 : 0);
    if (end < 4) return undefined;
    const ops = b.instructions.slice(end - 4, end);
    const [inc, init, length, index] = ops;
    if (inc?.opcode !== Opcode.ADDK || inc.a !== inc.b || init?.opcode !== Opcode.MULK ||
        init.b !== inc.a || init.a === inc.a || cap.capture.source !== init.a ||
        length?.opcode !== Opcode.LENGTH || index?.opcode !== Opcode.ADDK || index.b !== length.a ||
        length.a === init.a || index.a === init.a || ops.some(i => pinned.has(i.pc))) return undefined;
    return {inc, init, ops, before: b.instructions[end - 5]};
  };
  const beforeInitializedCapture = (b: (typeof cfg.blocks)[number], header: (typeof cfg.blocks)[number]) => {
    const end=b.instructions.length-(b.instructions.at(-1)?.opcode===Opcode.JUMP?1:0);
    const init=b.instructions[end-1];
    if(init?.opcode!==Opcode.MULK||init.a===init.b||pinned.has(init.pc))return;
    for(let n=0;n<Math.min(12,header.instructions.length-1);n++){
      const i=header.instructions[n]!;
      if(i.defs.includes(init.a)||i.jumpTarget!==undefined)break;
      const cap=header.instructions[n+1];
      if(i.opcode===Opcode.NEWCLOSURE&&cap?.capture?.type===CaptureType.REF&&cap.capture.source===init.a&&
        prototypes[proto.childProtoIds[i.d]??-1]?.numUpvalues===1)
        return {inc:init,init,ops:[init],before:b.instructions[end-2]};
    }
  };
  // Unoptimized bytecode can materialize both arithmetic literals.
  // Keep the preceding close on the backedge before sharing the reset.
  const beforeMaterializedCapture = (b: (typeof cfg.blocks)[number], header: (typeof cfg.blocks)[number]) => {
    const end = b.instructions.length - (b.instructions.at(-1)?.opcode === Opcode.JUMP ? 1 : 0);
    if (end < 4) return;
    const ops = b.instructions.slice(end - 4, end);
    const [step, add, factor, init] = ops;
    if (step?.opcode !== Opcode.LOADK || factor?.opcode !== Opcode.LOADK ||
        add?.opcode !== Opcode.ADD || add.a !== add.b || add.c !== step.a ||
        init?.opcode !== Opcode.MUL || init.b !== add.a || init.c !== factor.a ||
        init.a === add.a || step.a === add.a || factor.a === add.a ||
        proto.constants[step.d]?.kind !== "number" || proto.constants[factor.d]?.kind !== "number" ||
        ops.some(i => pinned.has(i.pc))) return;
    for (let n = 0; n < Math.min(12, header.instructions.length - 1); n++) {
      const current = header.instructions[n]!, cap = header.instructions[n + 1];
      if (current.defs.includes(init.a) || current.jumpTarget !== undefined) break;
      if (current.opcode === Opcode.NEWCLOSURE && cap?.capture?.type === CaptureType.REF &&
          cap.capture.source === init.a && prototypes[proto.childProtoIds[current.d] ?? -1]?.numUpvalues === 1)
        return {inc: step, init, ops, before: b.instructions[end - 5]};
    }
  };
  let code: Uint32Array | undefined;
  for (const header of cfg.blocks) {
    if (header.unreachable || header.predecessors.length !== 2) continue;
    const incoming = header.predecessors.map(id => cfg.blocks[id]!);
    const backedge = incoming.find(b => dom.dominates(header.id, b.id));
    const entry = incoming.find(b => !dom.dominates(header.id, b.id));
    if (!backedge || !entry || incoming.some(b => b.unreachable ||
        b.successors.length !== 1 || b.successors[0] !== header.id) ||
        backedge.instructions.at(-1)?.opcode !== Opcode.JUMP) continue;
    const first = suffix(entry) ?? beforeSharedClosure(entry, header) ?? beforeInitializedCapture(entry, header) ??
      beforeMaterializedCapture(entry, header);
    const repeated = suffix(backedge) ?? beforeSharedClosure(backedge, header) ?? beforeInitializedCapture(backedge, header) ??
      beforeMaterializedCapture(backedge, header);
    if (!first || !repeated || repeated.before?.opcode !== Opcode.CLOSEUPVALS ||
        repeated.before.a !== repeated.init.a || first.ops.length !== repeated.ops.length ||
        first.ops.some((i, n) => i.rawWord !== repeated.ops[n]?.rawWord || i.aux !== repeated.ops[n]?.aux))
      continue;
    const offset = first.inc.pc - repeated.inc.pc - 1;
    if (offset < -32768 || offset > 32767) continue;
    code ??= proto.code.slice();
    code[repeated.inc.pc] = encodeAd(Opcode.JUMP, 0, offset);
  }
  if (!code) return proto;
  const instructions = decodeCodeStream(code, proto.constants.length);
  for (const [n, i] of instructions.entries()) i.originalPc = proto.instructions[n]!.originalPc ?? i.pc;
  return { ...proto, code, instructions };
}

/** Two incoming copies of a call's callee and leading argument
 * can share the terminal preparation block. Neither the lookup nor
 * evaluation of any argument is moved across path-specific work. */
export function shareCallSetupPrefix(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length) return proto;
  const instructions = proto.instructions;
  const seenLookups = new Set<string>();
  if (!instructions.some(i => {
    if (i.opcode !== Opcode.GETIMPORT && i.opcode !== Opcode.GETGLOBAL) return false;
    const key = `${i.rawWord}:${i.aux}`;
    if (seenLookups.has(key)) return true;
    seenLookups.add(key);
    return false;
  })) return proto;
  const cfg = buildControlFlowGraph(proto);
  const pinned = new Set<number>();
  for (const i of instructions) {
    if (i.jumpTarget !== undefined && (isFastCall(i.opcode) ||
        i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)) {
      for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
    }
  }
  let code: Uint32Array | undefined;
  for (const tail of cfg.blocks) {
    if (tail.unreachable || tail.predecessors.length !== 2) continue;
    const predecessors = tail.predecessors.map(id => cfg.blocks[id]!);
    if (predecessors.some(b => b.unreachable || b.successors.length !== 1 ||
        b.successors[0] !== tail.id)) continue;
    const explicit = predecessors.filter(b => b.instructions.length === 3 &&
      b.instructions[2]?.opcode === Opcode.JUMP);
    const home = predecessors.find(b => b.instructions.length === 2 && b.fallthrough === tail.id) ??
      (explicit.length === 2 ? explicit[0] : undefined);
    const copy = explicit.find(b => b !== home);
    if (!copy || !home) continue;
    const [lookup, arg] = copy.instructions, [homeLookup, homeArg] = home.instructions;
    if (!lookup || !arg || (lookup.opcode !== Opcode.GETIMPORT && lookup.opcode !== Opcode.GETGLOBAL) ||
        arg.opcode !== Opcode.LOADK || arg.a !== lookup.a + 1 ||
        lookup.rawWord !== homeLookup?.rawWord || lookup.aux !== homeLookup.aux ||
        arg.rawWord !== homeArg?.rawWord ||
        [...copy.instructions, ...home.instructions].some(i => pinned.has(i.pc))) continue;
    const callIndex = tail.instructions.findIndex(i => i.opcode === Opcode.CALL && i.a === lookup.a);
    const call = tail.instructions[callIndex];
    if (callIndex < 0 || callIndex > 16 || call?.c !== 1 || call.b === 1 || pinned.has(call.pc)) continue;
    const before = tail.instructions.slice(0, callIndex);
    if (call.b > 1) {
      // A fixed frame permits only scalar argument setup before its call.
      if (!before.every(i => !pinned.has(i.pc) &&
          (i.opcode === Opcode.MOVE || i.opcode === Opcode.LOADK || i.opcode === Opcode.LOADN ||
           i.opcode === Opcode.LOADNIL || (i.opcode === Opcode.LOADB && i.c === 0)) &&
          i.a >= call.a + 2 && i.a < call.a + call.b)) continue;
    } else {
      // An open frame must be topped by the exact adjacent producer
      // supplied in the shared tail. No earlier operation may replace the
      // callee or leading argument, including through an open pack.
      const producer = before.at(-1);
      if (!producer || (producer.call?.resultCount !== "multret" &&
          (producer.opcode !== Opcode.GETVARARGS || producer.b !== 0)) ||
          !before.every(i => !pinned.has(i.pc) && i.a >= call.a + 2 &&
            (i.opcode === Opcode.MOVE || i.opcode === Opcode.LOADK || i.opcode === Opcode.LOADN ||
             i.opcode === Opcode.LOADNIL || i.opcode === Opcode.GETGLOBAL || i.opcode === Opcode.GETIMPORT ||
             i.opcode === Opcode.GETVARARGS || i.opcode === Opcode.CALL ||
             (i.opcode === Opcode.LOADB && i.c === 0)))) continue;
    }
    const offset = homeLookup.pc - lookup.pc - 1;
    if (offset < -32768 || offset > 32767) continue;
    code ??= proto.code.slice();
    code[lookup.pc] = encodeAd(Opcode.JUMP, 0, offset);
    code[lookup.pc + 1] = encodeAbc(Opcode.NOP, 0, 0, 0);
  }
  // A leading argument can have joined earlier than the call, while
  // its identical callee lookup is still duplicated in that sub-diamond.
  // Establish that every reaching lookup is the same before sharing it.
  for (const tail of cfg.blocks) {
    const call = tail.instructions[0];
    if (tail.unreachable || tail.predecessors.length !== 2 ||
        call?.opcode !== Opcode.CALL || call.b !== 2 || call.c !== 1 || pinned.has(call.pc)) continue;
    const paths = tail.predecessors.map(id => cfg.blocks[id]!);
    const long = paths.find(b => b.instructions.length === 3);
    const short = paths.find(b => b.instructions.length === 2);
    if (!long || !short || short.predecessors.length < 2 || short.predecessors.length > 6 ||
        paths.some(b => b.unreachable || b.successors.length !== 1 || b.successors[0] !== tail.id ||
          b.instructions.at(-1)?.opcode !== Opcode.JUMP || b.instructions.some(i => pinned.has(i.pc)))) continue;
    const [lookup, arg] = long.instructions, [sharedArg] = short.instructions;
    if (!lookup || (lookup.opcode !== Opcode.GETGLOBAL && lookup.opcode !== Opcode.GETIMPORT) ||
        lookup.a !== call.a || arg?.opcode !== Opcode.LOADK || arg.a !== call.a + 1 ||
        arg.rawWord !== sharedArg?.rawWord) continue;
    const sites: DecodedInstruction[] = [lookup];
    let home: DecodedInstruction | undefined;
    for (const id of short.predecessors) {
      const b = cfg.blocks[id]!, last = b.instructions.at(-1);
      const direct = b.fallthrough === short.id;
      const i = direct ? last : b.instructions.at(-2);
      if (b.unreachable || b.successors.length !== 1 || b.successors[0] !== short.id ||
          (!direct && last?.opcode !== Opcode.JUMP) || !i || i.rawWord !== lookup.rawWord ||
          i.aux !== lookup.aux || pinned.has(i.pc) || (!direct && pinned.has(last!.pc))) {
        home = undefined;
        break;
      }
      if (direct) home = i;
      else sites.push(i);
    }
    if (!home || sites.some(i => code && code[i.pc] !== proto.code[i.pc])) continue;
    const offsets = sites.map(i => home!.pc - i.pc - 1);
    if (offsets.some(offset => offset < -32768 || offset > 32767)) continue;
    code ??= proto.code.slice();
    for (const [n, i] of sites.entries()) {
      code[i.pc] = encodeAd(Opcode.JUMP, 0, offsets[n]!);
      code[i.pc + 1] = encodeAbc(Opcode.NOP, 0, 0, 0);
    }
  }
  // Both routes can end in just the same lookup, with every
  // argument already evaluated in the shared continuation.
  for (const tail of cfg.blocks) {
    const arg = tail.instructions[0];
    if (tail.unreachable || arg?.opcode !== Opcode.LOADK || tail.predecessors.length !== 2) continue;
    // When this is the nested leg of a fixed-call join, defer to the
    // whole-prefix proof above. Different leading arguments must retain
    // their separate callee/argument reaching definitions at that join.
    const direct = tail.successors.length === 1 && tail.instructions.length === 2 &&
      tail.instructions[1]?.opcode === Opcode.JUMP ? cfg.blocks[tail.successors[0]!] : undefined;
    const consumer = direct?.instructions[0];
    if (consumer?.opcode === Opcode.CALL && consumer.a + 1 === arg.a &&
        consumer.b === 2 && consumer.c === 1 && direct?.predecessors.length === 2) continue;
    const paths = tail.predecessors.map(id => cfg.blocks[id]!);
    const copy = paths.find(b => b.instructions.length === 2 && b.instructions[1]?.opcode === Opcode.JUMP);
    const home = paths.find(b => b.instructions.length === 1 && b.fallthrough === tail.id);
    if (!copy || !home || paths.some(b => b.unreachable || b.successors.length !== 1 ||
        b.successors[0] !== tail.id || b.instructions.some(i => pinned.has(i.pc)))) continue;
    const lookup = copy.instructions[0]!, target = home.instructions[0]!;
    if ((lookup.opcode !== Opcode.GETGLOBAL && lookup.opcode !== Opcode.GETIMPORT) ||
        lookup.a + 1 !== arg.a || lookup.rawWord !== target.rawWord || lookup.aux !== target.aux ||
        (code && (code[lookup.pc] !== proto.code[lookup.pc] || code[target.pc] !== proto.code[target.pc]))) continue;
    const offset = target.pc - lookup.pc - 1;
    if (offset < -32768 || offset > 32767) continue;
    code ??= proto.code.slice();
    code[lookup.pc] = encodeAd(Opcode.JUMP, 0, offset);
    code[lookup.pc + 1] = encodeAbc(Opcode.NOP, 0, 0, 0);
  }
  if (!code) return proto;
  const originalPcByPc = new Map(instructions.map(i => [i.pc, i.originalPc ?? i.pc]));
  const rewritten = decodeCodeStream(code, proto.constants.length);
  for (const i of rewritten) i.originalPc = originalPcByPc.get(i.pc) ?? i.pc;
  return { ...proto, code, instructions: rewritten };
}

/** Keep an effectful length lookup on each original route, while sharing
 * exact equivalent setup lanes before an existing common comparison. */
export function shareLoopLengthSetup(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length ||
      !proto.instructions.some(i => i.opcode === Opcode.JUMPBACK) ||
      !proto.instructions.some(i => i.opcode === Opcode.LENGTH)) return proto;
  const cfg = buildControlFlowGraph(proto);
  const pinned = new Set<number>();
  for (const i of proto.instructions) if (i.jumpTarget !== undefined &&
      (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)) {
    for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
  }
  let dom: ReturnType<typeof computeDominators> | undefined;
  const read = (b: (typeof cfg.blocks)[number]) => {
    const last = b.instructions.at(-1);
    const end = b.instructions.length - (last?.opcode === Opcode.JUMP ? 1 : 0);
    let start = end - 1;
    while (start >= Math.max(0, end - 6) && b.instructions[start]?.opcode !== Opcode.LENGTH) start--;
    if (start < Math.max(0, end - 6)) return undefined;
    const ops = b.instructions.slice(start, end), length = ops[0]!;
    if (ops.some(i => pinned.has(i.pc)) || (last?.opcode === Opcode.JUMP && pinned.has(last.pc)) ||
        ops.slice(1).some(i => i.a === length.a ||
          (i.opcode !== Opcode.LOADN && i.opcode !== Opcode.LOADK && i.opcode !== Opcode.MUL))) return undefined;
    return {length, key: ops.flatMap(i => [i.rawWord, i.aux]).join(":")};
  };
  let code: Uint32Array | undefined;
  for (const guard of cfg.blocks) {
    const test = guard.instructions[0];
    if (guard.unreachable || guard.instructions.length !== 1 || guard.predecessors.length !== 2 ||
        (test?.opcode !== Opcode.JUMPIFNOTLE && test?.opcode !== Opcode.JUMPIFLE &&
         test?.opcode !== Opcode.JUMPIFNOTLT && test?.opcode !== Opcode.JUMPIFLT) || pinned.has(test.pc)) continue;
    const preds = guard.predecessors.map(id => cfg.blocks[id]!);
    if (preds.some(b => b.unreachable || b.successors.length !== 1 || b.successors[0] !== guard.id)) continue;
    const a = read(preds[0]!), b = read(preds[1]!);
    if (!a || !b || a.key !== b.key || (test.a !== a.length.a && test.aux !== a.length.a)) continue;
    dom ??= computeDominators(cfg);
    const homes = preds.filter((p, n) => p.startPc === (n === 0 ? a : b).length.pc &&
      p.predecessors.some(id => {
        const block = cfg.blocks[id]!, last = block.instructions.at(-1);
        return !block.unreachable && dom!.dominates(guard.id, id) &&
          last?.opcode === Opcode.JUMPBACK && last.jumpTarget === p.startPc;
      }));
    if (homes.length !== 1) continue;
    const home = homes[0]!, copy = preds.find(p => p !== home)!;
    if (!dom.dominates(guard.id, copy.id)) continue;
    const from = (copy === preds[0] ? a : b).length.pc, to = (home === preds[0] ? a : b).length.pc;
    const offset = to - from - 1;
    if (offset < -32768 || offset > 32767) continue;
    code ??= proto.code.slice();
    code[from] = encodeAd(Opcode.JUMP, 0, offset);
  }
  if (!code) return proto;
  const instructions = decodeCodeStream(code, proto.constants.length);
  for (const [n, i] of instructions.entries()) i.originalPc = proto.instructions[n]!.originalPc ?? i.pc;
  return { ...proto, code, instructions };
}

/** A duplicated length test can look like a nested repeat after layout.
 * Share it only inside the dominating natural loop, with identical operands
 * and destinations on both edges. LENGTH (including __len) still runs
 * once at the original point in each iteration, not on both paths. */
export function shareLengthLoopHeader(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length) return proto;
  const lengths = new Set<number>();
  const hasCopiedLength = proto.instructions.some(i => {
    if (i.opcode !== Opcode.LENGTH) return false;
    if (lengths.has(i.rawWord)) return true;
    lengths.add(i.rawWord);
    return false;
  });
  if (!hasCopiedLength) return proto;
  const cfg = buildControlFlowGraph(proto);
  const windows = new Set<number>();
  for (const i of proto.instructions) {
    if (i.jumpTarget !== undefined && (isFastCall(i.opcode) ||
        i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)) {
      for (let pc = i.pc; pc <= i.jumpTarget; pc++) windows.add(pc);
    }
  }
  const route = (id: number): number | undefined => {
    const seen = new Set<number>();
    while (!seen.has(id) && seen.size < 8) {
      const block = cfg.blocks[id]!;
      if (!block.instructions.every(i => i.opcode === Opcode.JUMP || i.opcode === Opcode.NOP) ||
          block.successors.length !== 1) return id;
      seen.add(id);
      id = block.successors[0]!;
    }
    return undefined;
  };
  type Guard = { id: number; test: DecodedInstruction; length: DecodedInstruction; adjacent: boolean; yes: number; no: number };
  const groups = new Map<string, Guard[]>();
  const precedingLength = (block: (typeof cfg.blocks)[number]): DecodedInstruction | undefined => {
    const incoming = block.predecessors.map(id => cfg.blocks[id]!).filter(b => !b.unreachable);
    if (incoming.length < 2 || incoming.length > 8) return undefined;
    let same: DecodedInstruction | undefined;
    for (const pred of incoming) {
      if (pred.successors.length !== 1 || pred.successors[0] !== block.id) return undefined;
      const last = pred.instructions.at(-1);
      const length = last?.opcode === Opcode.JUMP || last?.opcode === Opcode.JUMPBACK || last?.opcode === Opcode.JUMPX
        ? pred.instructions.at(-2) : last;
      if (length?.opcode !== Opcode.LENGTH || windows.has(length.pc) ||
          (same && same.rawWord !== length.rawWord)) return undefined;
      same = length;
    }
    return same;
  };
  for (const block of cfg.blocks) {
    if (block.unreachable || block.branch === undefined || block.fallthrough === undefined) continue;
    const adjacent = block.instructions.length === 2;
    const test = block.instructions.at(-1);
    if ((test?.opcode !== Opcode.JUMPIFNOTLE && test?.opcode !== Opcode.JUMPIFLE &&
         test?.opcode !== Opcode.JUMPIFNOTLT && test?.opcode !== Opcode.JUMPIFLT) || windows.has(test.pc)) continue;
    const length = adjacent ? block.instructions[0] :
      block.instructions.length === 1 ? precedingLength(block) : undefined;
    if (length?.opcode !== Opcode.LENGTH || (test.a !== length.a && test.aux !== length.a) || windows.has(length.pc)) continue;
    const yes = route(block.branch), no = route(block.fallthrough);
    if (yes === undefined || no === undefined || yes === no) continue;
    const key = [length.rawWord, test.opcode, test.a, test.aux, yes, no].join(":");
    const entry = { id: block.id, test, length, adjacent, yes, no };
    const group = groups.get(key);
    if (group) group.push(entry); else groups.set(key, [entry]);
  }
  if (![...groups.values()].some(group => group.length > 1)) return proto;
  const dom = computeDominators(cfg);
  const loops = findNaturalLoops(cfg, dom);
  let code: Uint32Array | undefined;
  for (const group of groups.values()) {
    if (group.length !== 2) continue;
    for (const [header, copy] of [group, [...group].reverse()] as const) {
      if (!header || !copy || !dom.dominates(header.id, copy.id)) continue;
      const loop = loops.find(loop => loop.header === header.id && loop.kind === "while" &&
        loop.blocks.includes(copy.id) && loop.blocks.includes(header.yes) !== loop.blocks.includes(header.no));
      if (!loop || loop.blocks.some(id => {
        const last = cfg.blocks[id]!.instructions.at(-1)?.opcode;
        // Reusing the entry can change which loop owns the live scratch
        // phis on paths that leave a nested iterator. Until those phis
        // can be placed on their exact edges, retain the original layout.
        return last === Opcode.FORNPREP || last === Opcode.FORNLOOP ||
          last === Opcode.FORGLOOP;
      })) continue;
      // If the header receives its own length from incoming paths, enter
      // its comparison only after the copy's original LENGTH has run.
      // Do not evaluate length twice (it may invoke __len).
      if (header.adjacent && !copy.adjacent) continue;
      const from = header.adjacent ? copy.length.pc : copy.test.pc;
      const to = header.adjacent ? header.length.pc : header.test.pc;
      const offset = to - from - 1;
      if (offset < -32768 || offset > 32767) continue;
      code ??= proto.code.slice();
      // The block has no incoming edges to its interior: preserving its
      // width leaves every other edge and every original interrupt intact.
      code[from] = encodeAd(Opcode.JUMP, 0, offset);
      if (!header.adjacent) code[from + 1] = encodeAbc(Opcode.NOP, 0, 0, 0);
      break;
    }
  }
  if (!code) return proto;
  const instructions = decodeCodeStream(code, proto.constants.length);
  const original = new Map(proto.instructions.map(i => [i.pc, i.originalPc ?? i.pc]));
  for (const i of instructions) i.originalPc = original.get(i.pc) ?? i.pc;
  return { ...proto, code, instructions };
}

function noOpenReferenceWindow(cfg: ReturnType<typeof buildControlFlowGraph>, highestRef: number,
  id: number, pc: number, low: number): boolean {
  if (low > highestRef) return true;
  const pending = [{ id, pc, high: highestRef + 1 }];
  const seen = new Set<string>();
  while (pending.length) {
    let { id, pc, high } = pending.pop()!;
    const key = `${id}:${pc}:${high}`;
    if (seen.has(key)) continue;
    if (seen.size >= 96) return false;
    seen.add(key);
    const block = cfg.blocks[id]!;
    if (block.unreachable) continue;
    for (let j = block.instructions.length - 1; j >= 0; j--) {
      const i = block.instructions[j]!;
      if (i.pc >= pc) continue;
      if (i.opcode === Opcode.CLOSEUPVALS) high = Math.min(high, i.a);
      if (high <= low) break;
      if (i.capture?.type === CaptureType.REF && i.capture.source >= low && i.capture.source < high) return false;
    }
    if (high > low) for (const pred of block.predecessors) pending.push({id: pred, pc: Infinity, high});
  }
  return true;
}

/** Two linear producers may share an open, zero-result consumer. Keep
 * the original fallthrough and put the explicit incoming edge through a
 * private copy of just that call; the rest of the continuation is shared.
 * The VM top and exact instruction order on either path are unchanged. */
export function splitLinearOpenConsumer(proto: Prototype): Prototype {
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
       pinned.has(sink.pc) || pinned.has(next.pc)) continue;
    const preds=join.predecessors.map(id=>cfg.blocks[id]!);
    if(preds.some(b=>b.unreachable || b.successors.length!==1 || b.successors[0]!==join.id)) continue;
    const incoming=preds.find(b=>b.instructions.at(-1)?.opcode===Opcode.JUMP && b.branch===join.id);
    const other=preds.find(b=>b!==incoming);
    if(!incoming || !other)continue;
    const otherJump = other.instructions.at(-1)?.opcode === Opcode.JUMP && other.branch === join.id;
    if (!otherJump && other.fallthrough !== join.id) continue;
    const jump=incoming.instructions.at(-1)!;
    // A laid-out second lane may also end in an ordinary jump. Both
    // producers keep their original orders and top, and only the first
    // edge needs a private consumer. Do not fold interrupting jumps.
    const producers=[incoming.instructions.at(-2),other.instructions.at(otherJump ? -2 : -1)];
    if(pinned.has(jump.pc) || producers.some(p=>!p || p.a<=sink.a || pinned.has(p.pc) ||
       (p.call?.resultCount!=="multret" && (p.opcode!==Opcode.GETVARARGS || p.b!==0))))continue;
    // Source may read the fixed operands before evaluating its open
    // producer; reject a REF that could change them during that call.
    if (!noOpenReferenceWindow(cfg, highestRef, incoming.id, producers[0]!.pc, sink.a) ||
        !noOpenReferenceWindow(cfg, highestRef, other.id, producers[1]!.pc, sink.a)) continue;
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
export function shareRepeatParityEntry(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length || !proto.instructions.some((i, n) =>
    i.opcode === Opcode.MOD || i.opcode === Opcode.MODK ||
    (i.opcode === Opcode.MUL && proto.instructions[n + 2]?.opcode === Opcode.JUMPIFLT) ||
    (i.opcode === Opcode.ADDK && proto.instructions[n + 2]?.opcode === Opcode.JUMPIFNOTLE))) return proto;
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
  const plain = (id: number | undefined): number | undefined => {
    for (let depth = 0; id !== undefined && depth < 6; depth++) {
      const b = cfg.blocks[id]!;
      if (b.instructions.some(i => i.opcode !== Opcode.JUMP && i.opcode !== Opcode.NOP)) return id;
      if (b.successors.length !== 1 || b.instructions.some(i => pinned.has(i.pc))) break;
      id = b.successors[0];
    }
    return undefined;
  };
  type GuardLane = { block: (typeof cfg.blocks)[number]; start: number; literal: boolean };
  const fullGuards = new Map<string, GuardLane[]>();
  for (const b of cfg.blocks) {
    if (b.unreachable) continue;
    const tail = b.instructions.at(-1);
    const simple = tail?.opcode === Opcode.JUMPIFNOTLE;
    const ops = b.instructions.slice(simple ? -3 : -4);
    const [inc, middle, next, last] = ops;
    const [derived, literal, test] = simple ? [undefined, middle, next] : [middle, next, last];
    if (inc?.opcode !== Opcode.ADDK || inc.a !== inc.b || literal?.opcode !== Opcode.LOADK ||
        !test || ops.some(i => pinned.has(i.pc))) continue;
    const parity = derived?.opcode === Opcode.MODK && derived.b === inc.a &&
      test.opcode === Opcode.JUMPIFEQ && test.a === derived.a && test.aux === literal.a;
    const productBound = derived?.opcode === Opcode.MUL && (derived.b === inc.a || derived.c === inc.a) &&
      test.opcode === Opcode.JUMPIFLT && test.a === literal.a && test.aux === derived.a;
    const literalTest = simple && test.aux === literal.a && test.a !== inc.a &&
      proto.constants[literal.d]?.kind === "string";
    if (!parity && !productBound && !literalTest) continue;
    const yes = plain(b.branch), no = plain(b.fallthrough);
    if (yes === undefined || no === undefined || yes === no) continue;
    const key = [inc.rawWord, derived?.rawWord, literal.rawWord, test.opcode, test.a, test.aux, yes, no].join(":");
    const group = fullGuards.get(key), lane = {block: b, start: inc.pc, literal: literalTest};
    if (group) group.push(lane);
    else fullGuards.set(key, [lane]);
  }
  for (const group of fullGuards.values()) {
    if (group.length !== 2) continue;
    const isPollingEntry = ({block: b, start}: GuardLane) => b.startPc === start && b.predecessors.some(id => {
      const parent = cfg.blocks[id]!;
      return !parent.unreachable && parent.instructions.at(-1)?.opcode === Opcode.JUMPBACK &&
        parent.branch === b.id;
    });
    let first = group.find(isPollingEntry), copy = group.find(lane => lane !== first);
    dom ??= computeDominators(cfg);
    if (!first && group[0]!.literal) {
      // Shuffled code may have only ordinary entries to the repeated
      // packet. Its exact head is owned by a distinct peeled preheader.
      first = group.find(lane => lane.block.startPc === lane.start &&
        group.some(other => other.block.startPc !== other.start && dom!.dominates(other.block.id, lane.block.id)));
      copy = group.find(lane => lane !== first);
    }
    if (!first || !copy || isPollingEntry(copy)) continue;
    // The first execution can end a peeled prefix in an outer block.
    // Redirect only its guard suffix; the enclosing initialization stays.
    if (!dom.dominates(first.block.id, copy.block.id) &&
        !dom.dominates(copy.block.id, first.block.id)) continue;
    const offset = first.start - copy.start - 1;
    if (offset < -32768 || offset > 32767) continue;
    code ??= proto.code.slice();
    code.fill(0, copy.start, copy.block.endPc);
    code[copy.start] = encodeAd(Opcode.JUMP, 0, offset);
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
  if(proto.locals.length || proto.feedback.length || !proto.instructions.some(i=>i.opcode===Opcode.JUMPBACK || i.opcode===Opcode.FORNLOOP))return proto;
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
    b:(typeof cfg.blocks)[number]; test:DecodedInstruction; poll:boolean; scratch?:{slot:number;value:number};
  }>(b=>{
    const test=b.instructions.at(-1)!;
    const incoming=b.predecessors.map(id=>cfg.blocks[id]!.instructions.at(-1));
    const poll=incoming.some(i=>i?.opcode===Opcode.JUMPBACK);
    if(b.unreachable || !cyclic.has(b.id) || refs.has(test.a) ||
       b.instructions.some(i=>protectedPcs.has(i.pc)) ||
       (!poll && !incoming.some(i=>i?.opcode===Opcode.FORNLOOP)))return [];
    if (b.instructions.length === 1 && (test.opcode === Opcode.JUMPXEQKN ||
        (!poll && (test.opcode === Opcode.JUMPIF || test.opcode === Opcode.JUMPIFNOT)))) return [{b,test,poll}];
    const load=b.instructions[0]!;
    if(b.instructions.length!==2 || (test.opcode!==Opcode.JUMPIFEQ && test.opcode!==Opcode.JUMPIFNOTEQ) ||
       (load.opcode!==Opcode.LOADK && load.opcode!==Opcode.LOADN) || test.a===load.a ||
       test.aux!==load.a || refs.has(load.a))return [];
    const value=resultOf(load,new Map(),proto);
    if(typeof value!=="number")return [];
    return [{b,test,poll,scratch:{slot:load.a,value}}];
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
      if(!g.poll || !facts.has(g.test.a))return false;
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
  if (!code) {
    // A first numeric iteration may bypass an already-proved inner test,
    // while FORNLOOP must still run it after the register has changed.
    // Restore only the implicit first-trip edge; keep all explicit
    // incoming jumps to the body and all polling edges untouched.
    let initialFacts: ReturnType<typeof constantsAt> | undefined;
    for (const entry of cfg.blocks) {
      const prep = entry.instructions.at(-1);
      if (entry.unreachable || cyclic.has(entry.id) || prep?.opcode !== Opcode.FORNPREP ||
          entry.fallthrough === undefined || entry.branch === undefined || protectedPcs.has(prep.pc)) continue;
      const body = skip(entry.fallthrough);
      if (body === undefined || !cyclic.has(body)) continue;
      const eligible = guards.filter(g => !g.scratch && (g.test.a < prep.a || g.test.a > prep.a + 2) &&
        g.b.predecessors.some(id => {
          const step = cfg.blocks[id]!.instructions.at(-1);
          return step?.opcode === Opcode.FORNLOOP && step.a === prep.a && step.jumpTarget === g.b.startPc;
        }));
      if (!eligible.length) continue;
      initialFacts ??= constantsAt(proto);
      const state = initialFacts.get(prep.pc);
      if (!state) continue;
      const matched = eligible.filter(g => {
        if (!state.has(g.test.a)) return false;
        if (g.test.opcode === Opcode.JUMPIF || g.test.opcode === Opcode.JUMPIFNOT) {
          // The invariant-guard pass can use the original direct body
          // when the flag is never written. Restore a shared test only
          // for a flag that the active iterator's lanes can change.
          const pending = [body], seen = new Set<number>();
          let written = false;
          while (pending.length > 0 && seen.size < 64 && !written) {
            const id = pending.pop()!;
            if (seen.has(id) || id === g.b.id || id === entry.branch) continue;
            seen.add(id);
            const b = cfg.blocks[id]!;
            if (b.unreachable || !cyclic.has(id)) continue;
            written = b.instructions.some(i => i.defs.includes(g.test.a));
            if (b.instructions.at(-1)?.opcode !== Opcode.FORNLOOP) pending.push(...b.successors);
          }
          if (!written) return false;
        }
        const result = branchOf(g.test, state, proto);
        return result !== undefined && body === skip(result ? g.b.branch : g.b.fallthrough) &&
          body !== skip(result ? g.b.fallthrough : g.b.branch);
      });
      if (matched.length !== 1) continue;
      const insertion = prep.pc + prep.width, guard = matched[0]!.b.startPc;
      if (protectedPcs.has(insertion)) continue;
      const relocate = (pc: number) => pc < insertion ? pc : pc + 1;
      const shifted = new Uint32Array(proto.code.length + 1);
      shifted.set(proto.code.subarray(0, insertion));
      shifted.set(proto.code.subarray(insertion), insertion + 1);
      const delta = relocate(guard) - insertion - 1;
      if (delta < -32768 || delta > 32767) continue;
      shifted[insertion] = encodeAd(Opcode.JUMP, 0, delta);
      let valid = true;
      for (const i of proto.instructions) {
        if (i.jumpTarget === undefined) continue;
        const pc = relocate(i.pc), target = relocate(i.jumpTarget);
        const delta = target - pc - 1;
        if (delta === i.jumpTarget - i.pc - 1) continue;
        if (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT) {
          valid = false;
          break;
        }
        if (i.opcode === Opcode.JUMPX) {
          if (delta < -8388608 || delta > 8388607) { valid = false; break; }
          shifted[pc] = encodeE(i.opcode, delta);
        } else {
          if (delta < -32768 || delta > 32767) { valid = false; break; }
          shifted[pc] = encodeAd(i.opcode, i.a, delta);
        }
      }
      if (!valid) continue;
      const sources = new Map(proto.instructions.map(i => [relocate(i.pc), i.originalPc ?? i.pc]));
      const instructions = decodeCodeStream(shifted, proto.constants.length);
      for (const i of instructions) i.originalPc = sources.get(i.pc) ?? prep.originalPc ?? prep.pc;
      const line = (pc: number) => lineAt(proto, pc === insertion ? prep.pc : pc < insertion ? pc : pc - 1) ?? proto.lineDefined;
      return { ...proto, code: shifted, instructions, lineInfo: proto.lineInfo && {
        lineGapLog2: 0, deltas: new Uint8Array(shifted.length),
        absolute: Int32Array.from(shifted, (_, pc) => line(pc) - (pc ? line(pc - 1) : 0)),
      }};
    }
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
export function foldStepLessLiteralPrep(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length) return proto;
  const stepped = new Set(proto.instructions.filter(i => i.opcode === Opcode.FORNLOOP).map(i => i.a));
  if (!proto.instructions.some(i => i.opcode === Opcode.FORNPREP)) return proto;
  const cfg = buildControlFlowGraph(proto);
  const captured = new Set(proto.instructions.flatMap(i =>
    i.capture?.type === CaptureType.REF ? [i.capture.source] : []));
  let dom: ReturnType<typeof computeDominators> | undefined;
  const indexByPc = new Map(proto.instructions.map((i, at) => [i.pc, at]));
  const skipStubs = (pc: number | undefined): number | undefined => {
    for (let n = 0; pc !== undefined && n < 16; n++) {
      const at = indexByPc.get(pc);
      if (at === undefined) return undefined;
      const op = proto.instructions[at]!;
      if (op.opcode === Opcode.JUMP || op.opcode === Opcode.JUMPX) pc = op.jumpTarget;
      else if (op.opcode === Opcode.NOP) pc = proto.instructions[at + 1]?.pc;
      else return pc;
    }
    return undefined;
  };
  const explicitPairs = new Set<string>();
  for (const [at, insn] of proto.instructions.entries()) {
    if (insn.opcode !== Opcode.FORNLOOP) continue;
    const entry = skipStubs(insn.jumpTarget), exit = skipStubs(proto.instructions[at + 1]?.pc);
    if (entry !== undefined && exit !== undefined) explicitPairs.add(`${insn.a}:${entry}:${exit}`);
  }
  const pinned = new Set<number>();
  for (const i of proto.instructions) if (i.jumpTarget !== undefined &&
      (isFastCall(i.opcode) || i.opcode === Opcode.FINCONSTRUCT))
    for (let pc = i.pc; pc <= i.jumpTarget; pc++) pinned.add(pc);
  let code: Uint32Array | undefined;
  for (const b of cfg.blocks) {
    const prep = b.instructions.at(-1);
    if (b.unreachable || prep?.opcode !== Opcode.FORNPREP ||
        prep.jumpTarget === undefined || pinned.has(prep.pc) || b.instructions.length < 4) continue;
    const reset = (pc: number | undefined) => {
      const start = skipStubs(pc);
      if (start === undefined) return undefined;
      const at = indexByPc.get(start)!;
      const op = proto.instructions[at]!;
      if ((op.opcode !== Opcode.LOADN && op.opcode !== Opcode.LOADK) || op.a !== prep.a) return undefined;
      const next = skipStubs(proto.instructions[at + 1]?.pc);
      return next === undefined || next === op.pc ? undefined : `${op.rawWord}:${next}`;
    };
    const takeReset = reset(prep.pc + prep.width), skipReset = reset(prep.jumpTarget);
    // Both entry routes can terminate this numeric window immediately
    // and enter the same block with an identical replacement value.
    if (stepped.has(prep.a) && (takeReset === undefined || takeReset !== skipReset)) {
      // Only the reachable lane matters: another loop after the prep's
      // own join may reuse the same three registers. Stop at that join;
      // refuse a real same-window step, a different entry, or ambiguity.
      if (b.fallthrough === undefined || b.branch === undefined) continue;
      const entry = skipStubs(prep.pc + prep.width), exit = skipStubs(prep.jumpTarget);
      // An unreachable step can still be the explicit marker that describes
      // this exact prepared range. Preserve its reconstruction ownership.
      if (entry === undefined || exit === undefined) continue;
      if (explicitPairs.has(`${prep.a}:${entry}:${exit}`)) {
        // A marker can remain after the actual body unconditionally
        // breaks and the first live successor reuses the limit slot.
        // Do not fold normal terminal loops with a still-owned window.
        const init = proto.instructions[indexByPc.get(entry)!];
        if (!init || init.a !== prep.a || (init.opcode !== Opcode.LOADN && init.opcode !== Opcode.LOADK &&
            init.opcode !== Opcode.GETGLOBAL && init.opcode !== Opcode.GETIMPORT)) continue;
      }
      dom ??= computeDominators(cfg);
      const work = [b.fallthrough], seen = new Set<number>();
      let safe = true;
      while (work.length) {
        const id = work.pop()!;
        if (id === b.branch || seen.has(id) || cfg.blocks[id]!.unreachable) continue;
        if (id === b.id || seen.size >= 96 || !dom.dominates(b.id, id) ||
            cfg.blocks[id]!.instructions.some(i => i.opcode === Opcode.FORNLOOP && i.a === prep.a)) {
          safe = false;
          break;
        }
        seen.add(id);
        work.push(...cfg.blocks[id]!.successors);
      }
      if (!safe) continue;
    }
    let start = b.instructions.length - 1;
    while (start > 0 && b.instructions.length - start <= 12) {
      const i = b.instructions[start - 1]!;
      if (pinned.has(i.pc) || (i.opcode !== Opcode.LOADN && i.opcode !== Opcode.LOADK &&
          i.opcode !== Opcode.MINUS && i.opcode !== Opcode.MOVE && i.opcode !== Opcode.MUL)) break;
      start--;
    }
    const values: Facts = new Map();
    for (const i of b.instructions.slice(start, -1)) transfer(i, values, proto, captured);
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
export function shareStepLessPrepExit(proto: Prototype): Prototype {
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
          i.opcode === Opcode.LOADN || i.opcode === Opcode.LOADK || i.opcode === Opcode.LOADNIL ||
          i.opcode === Opcode.MOVE || i.opcode === Opcode.CLOSEUPVALS ||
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
export function threadKnownTruthEntries(proto: Prototype): Prototype {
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
  const nilResetPoll = (insn: DecodedInstruction, test: DecodedInstruction): boolean => {
    const before = insns[(index.get(insn.pc) ?? 0) - 1];
    return insn.opcode === Opcode.JUMPBACK && before?.opcode === Opcode.LOADNIL && before.a === test.a;
  };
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
        insn.opcode !== Opcode.JUMPIF && insn.opcode !== Opcode.JUMPIFNOT && !nilResetPoll(insn, test)) continue;
    const group = entries.get(test.pc);
    if (group) group.push(insn); else entries.set(test.pc, [insn]);
  }
  if (![...entries.values()].some(xs => xs.length >= 2 ||
      xs.some(i => i.opcode === Opcode.JUMPBACK))) return proto;
  const facts = constantsAt(proto);
  const code = proto.code.slice();
  let changed = false;
  for (const [pc, sources] of entries) {
    const test = insns[index.get(pc)!]!;
    if ((!sources.some(i => nilResetPoll(i, test)) && sources.length < 2) || facts.get(pc)?.has(test.a)) continue;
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
  // cached DUPCLOSURE must use the exact same zero-capture template slot.
  const openingPacket = (at: number, step: DecodedInstruction):
    {end: number; identity: string; significant: boolean; openPair: boolean} | undefined => {
    const i = insns[at];
    if (!i) return undefined;
    let end = at + 1, significant = false, openPair = false;
    if (i.opcode === Opcode.NEWCLOSURE) {
      if (i.a <= step.a + 2) return undefined;
      const count = prototypes[proto.childProtoIds[i.d] ?? -1]?.numUpvalues;
      if (count === undefined || count > 16 || insns.slice(end, end + count).length !== count ||
          insns.slice(end, end + count).some(x => x.opcode !== Opcode.CAPTURE || !x.capture || targets.has(x.pc))) return undefined;
      end += count;
      significant = true;
    } else if (i.opcode === Opcode.DUPCLOSURE) {
      // In a single prototype, matching the exact constant entry keeps the
      // same template, environment check and allocation behavior. A fresh
      // closure or a different template is not interchangeable with it.
      const template = proto.constants[i.d];
      if (i.a <= step.a + 2 || template?.kind !== "closure" ||
          prototypes[template.protoId]?.numUpvalues !== 0) return undefined;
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
    } else if (i.opcode === Opcode.NEWTABLE || i.opcode === Opcode.DUPTABLE) {
      // Each copied instruction still allocates a fresh table. For a
      // template compare the same constant slot, not just a similar key set.
      if (i.opcode === Opcode.DUPTABLE && i.a <= step.a + 2) return undefined;
      significant = true;
    } else if (i.opcode === Opcode.CALL) {
      // A fixed-argument producer and immediately adjacent consumer are
      // one exact dynamic-top packet. Either call alone is insufficient.
      if (i.b === 0) return undefined;
      if (i.c === 0) {
        const sink = insns[end];
        if (sink?.opcode !== Opcode.CALL || sink.b !== 0 || sink.c !== 1 ||
            sink.a >= i.a || sink.a <= step.a + 2 || targets.has(sink.pc)) return undefined;
        end++;
        openPair = true;
      }
      significant = true;
    } else if (i.opcode === Opcode.GETGLOBAL || i.opcode === Opcode.GETIMPORT ||
        i.opcode === Opcode.GETTABLEKS || i.opcode === Opcode.GETTABLE || i.opcode === Opcode.GETUPVAL ||
        i.opcode === Opcode.LENGTH) {
      significant = true; // may consult the environment or a metamethod
    } else if (i.opcode !== Opcode.MOVE && i.opcode !== Opcode.LOADN && i.opcode !== Opcode.LOADK &&
        i.opcode !== Opcode.LOADKX && i.opcode !== Opcode.LOADNIL && i.opcode !== Opcode.ADD &&
        i.opcode !== Opcode.ADDK &&
        i.opcode !== Opcode.MULK && i.opcode !== Opcode.MUL && i.opcode !== Opcode.MINUS &&
        i.opcode !== Opcode.POWK &&
        i.opcode !== Opcode.SUB && i.opcode !== Opcode.SUBK &&
        i.opcode !== Opcode.CONCAT &&
        i.opcode !== Opcode.SETTABLE && i.opcode !== Opcode.SETTABLEKS && i.opcode !== Opcode.CLOSEUPVALS &&
        (i.opcode !== Opcode.LOADB || i.c !== 0)) return undefined;
    return {end, identity: insns.slice(at,end).flatMap(x=>[x.rawWord,x.aux]).join(":"), significant, openPair};
  };
  let openingPost: ReturnType<typeof computePostDominators> | undefined;
  let openingLiveness: ReturnType<typeof computeLiveness> | undefined;
  const sameOpeningGuard = (left: number, right: number, step: DecodedInstruction): boolean => {
    const x=insns[left]!,y=insns[right]!;
    if ((x.opcode!==Opcode.JUMPIF && x.opcode!==Opcode.JUMPIFNOT &&
         x.opcode!==Opcode.JUMPIFEQ && x.opcode!==Opcode.JUMPIFNOTEQ &&
         x.opcode!==Opcode.JUMPIFLT && x.opcode!==Opcode.JUMPIFNOTLT &&
         x.opcode!==Opcode.JUMPIFLE && x.opcode!==Opcode.JUMPIFNOTLE &&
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
    if (firstOp !== undefined && leadsToStep(firstOp, step)) return true;
    // A copied entry guard may break rather than reconverge at the step.
    // Both copies must still agree on their branches, and the bypass must
    // end at the very same continuation as normal iterator exhaustion.
    const exitAt = skip(index.get(step.pc)! + 1);
    const exit = exitAt === undefined ? undefined : cfg.blockOfPc.get(insns[exitAt]!.pc);
    if (exit === undefined) return false;
    const reachesOnlyExit = (from: number): boolean => {
      const start = cfg.blockOfPc.get(insns[from]!.pc);
      if (start === undefined) return false;
      const open = new Set<number>(), proved = new Set<number>();
      const visit = (id: number): boolean => {
        if (id === exit || proved.has(id)) return true;
        if (open.has(id) || open.size + proved.size >= 12) return false;
        const block = cfg.blocks[id]!;
        if (!block.successors.length || block.instructions.some(i =>
          i.opcode === Opcode.FORNLOOP || i.opcode === Opcode.FORGLOOP)) return false;
        open.add(id);
        const ok = block.successors.every(visit);
        open.delete(id);
        if (ok) proved.add(id);
        return ok;
      };
      return visit(start);
    };
    return (leadsToStep(insns[xYes]!, step) && reachesOnlyExit(xNo)) ||
      (leadsToStep(insns[xNo]!, step) && reachesOnlyExit(xYes));
  };
  const sharesPeeledOpening = (first: number, repeated: number, step: DecodedInstruction, requireGuard = false): boolean => {
    let f=first, r=repeated, significant=false, provedOpenPair=false;
    for (let n=0;n<=12;n++) {
      const left=skip(f), right=skip(r);
      if (left === undefined || right === undefined) return false;
      if (left === right) {
        const common = insns[left]!;
        // A shared per-iteration close must not also end cells from an
        // enclosing scope. Leave those entry lanes in their original form.
        if (common.opcode === Opcode.CLOSEUPVALS && common.a <= step.a + 2) return false;
        let nestedIterator = false;
        if (requireGuard && !provedOpenPair && significant) {
          const cfg = guardCfg ??= buildControlFlowGraph(proto);
          const home = cfg.blockOfPc.get(common.pc);
          const nested = home === undefined ? undefined : cfg.blocks[home]!.instructions.at(-1);
          // Both identical prefixes lead to one actual nested iterator
          // setup before the outer numeric step. Its register window
          // must be distinct from the outer controls.
          nestedIterator = nested !== undefined && nested.a > step.a + 2 &&
            (nested.opcode === Opcode.FORGPREP || nested.opcode === Opcode.FORGPREP_NEXT ||
              nested.opcode === Opcode.FORGPREP_INEXT);
        }
        return (!requireGuard || provedOpenPair || nestedIterator) && significant &&
          left !== first && left !== repeated && leadsToStep(common,step);
      }
      if (significant && sameOpeningGuard(left,right,step)) return true;
      // Explicit transfers to the start of a packet are fine. Entry
      // through its middle is excluded by the individual packet proofs.
      const a=openingPacket(left,step), b=openingPacket(right,step);
      if (!a || !b || a.identity !== b.identity) return false;
      f=a.end;
      r=b.end;
      significant ||= a.significant;
      provedOpenPair ||= a.openPair;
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
    // A peeled copy may have its own fixed CALL. Compare that exact
    // operation too; the continuation key is the verified real iterator
    // step, not the address where either copy executed the call.
    return {key: [global.rawWord, global.aux, field.rawWord, field.aux, arg1.rawWord, arg2.rawWord,
      call.rawWord].join(":"), tail: index.get(step.pc)!};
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
  const literalGuardBeforeBody = (left:number,right:number,step:DecodedInstruction):boolean=>{
    const a=insns[left], b=insns[right];
    if(!a || !b || (a.opcode!==Opcode.LOADN && a.opcode!==Opcode.LOADK) ||
       a.rawWord!==b.rawWord || a.a<=step.a+2) return false;
    const initial=resultOf(a,new Map(),proto);
    if(typeof initial!=="number")return false;
    const guardAt=skip(left+1); let body=skip(right+1);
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
    const sameBound = (bound.opcode === Opcode.LOADN || bound.opcode === Opcode.LOADK) &&
      insns[body]?.rawWord === bound.rawWord && insns[body]?.aux === bound.aux;
    const selected = skip(guardAt + 2);
    // A peeled comparison can enter *at* the other lane's identical
    // load, or enter just after it when the two loads are private copies.
    // Preserve the exact shared destination before skipping a private copy.
    if (sameBound && selected !== body) body = skip(body + 1);
    if (body === undefined) return false;
    if((bound.opcode!==Opcode.LOADN && bound.opcode!==Opcode.LOADK) || bound.a<=step.a+2 || bound.a===a.a ||
       test?.opcode!==Opcode.JUMPIFNOTLT || test.a!==a.a || test.aux!==bound.a || selected!==body ||
       (!sameBound && insns.some(i=>i.capture?.type===CaptureType.REF && i.capture.source===bound.a))) return false;
    const limit=resultOf(bound,new Map(),proto), other=skip(index.get(test.jumpTarget!));
    if(typeof limit!=="number" || !(initial<limit) || other===undefined || other===body ||
       (!sameBound && other!==index.get(step.pc) && !leadsToStep(insns[other]!,step)))return false;
    // Both lanes loaded the exact scratch value before entering the
    // same body, so the redundant primitive test changes no registers.
    if (sameBound) return true;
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
  // Either lane can have the redundant first inner test after peeling.
  // The same scratch-kill/constant proof is required in either direction.
  const sameLiteralGuardOpening = (first: number, repeated: number, step: DecodedInstruction): boolean =>
    literalGuardBeforeBody(first, repeated, step) || literalGuardBeforeBody(repeated, first, step);
  const sameInnerIteratorStart = (first: number, repeated: number, step: DecodedInstruction): boolean => {
    const a = insns[first], b = insns[repeated];
    if (!a || (a.opcode !== Opcode.LOADN && a.opcode !== Opcode.LOADK) ||
        a.rawWord !== b?.rawWord || a.a <= step.a + 2 ||
        typeof resultOf(a, new Map(), proto) !== "number") return false;
    const shared = skip(first + 1);
    if (shared === undefined || shared !== skip(repeated + 1)) return false;
    const start = insns[shared]!, cfg = guardCfg ??= buildControlFlowGraph(proto);
    const id = cfg.blockOfPc.get(start.pc), block = id === undefined ? undefined : cfg.blocks[id];
    const prep = block?.instructions.at(-1);
    // Both lanes initialize the inner index before one common
    // preparation. Match its exact register window, not an unrelated
    // scalar that happens to have the same value before the outer step.
    return prep?.opcode === Opcode.FORNPREP && prep.a > step.a + 2 && prep.a + 2 === a.a &&
      block!.instructions.every(i => i.pc < start.pc || i === prep || !i.defs.includes(a.a)) &&
      leadsToStep(start, step);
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
      const closureBeforeInnerGuard = (first: number) => {
        const make = insns[first], capture = insns[first + 1];
        const other = insns[repeatedAt], otherCapture = insns[repeatedAt + 1];
        return make?.opcode === Opcode.NEWCLOSURE && make.rawWord === other?.rawWord &&
          make.a > step.a + 2 && capture?.capture?.type === CaptureType.VAL &&
          capture.capture.source === step.a + 2 && capture.rawWord === otherCapture?.rawWord &&
          !targets.has(capture.pc) && !targets.has(otherCapture!.pc) &&
          prototypes[proto.childProtoIds[make.d] ?? -1]?.numUpvalues === 1 &&
          sameLiteralGuardOpening(first + 2, repeatedAt + 2, step);
      };
      matching = repeated ? candidates.filter(first => {
        const entry = match(first, step);
        // An exact store can be duplicated with the allocation rather than
        // already shared. The general packet proof checks both stores and
        // the common real step without merging any closure instances.
        return (entry?.key === repeated.key && entry.tail === repeated.tail) ||
          (single !== undefined && sharesPeeledOpening(first,repeatedAt,step));
      }) : candidates.filter(first => closureBeforeInnerGuard(first) || sharesPeeledOpening(first, repeatedAt, step));
    } else if (insns[repeatedAt]?.opcode === Opcode.GETVARARGS) {
      // A fixed vararg read, closure and fresh table may be copied as the
      // peeled numeric-for entry. Keep the exact closure opcode/constant
      // (a cached closure is not interchangeable with a fresh allocation).
      const packet = (from:number) => {
        const [args,closure,table]=insns.slice(from,from+3);
        if (!proto.isVararg || args?.opcode !== Opcode.GETVARARGS || args.b < 2 ||
            (closure?.opcode !== Opcode.NEWCLOSURE && closure?.opcode !== Opcode.DUPCLOSURE) ||
            args.a <= step.a + 2 || closure.a <= step.a + 2 || targets.has(closure.pc)) return undefined;
        const template=proto.constants[closure.d];
        if(closure.opcode===Opcode.DUPCLOSURE && template?.kind!=="closure")return undefined;
        const child=closure.opcode===Opcode.DUPCLOSURE && template?.kind==="closure"
          ? template.protoId : proto.childProtoIds[closure.d];
        if (prototypes[child ?? -1]?.numUpvalues !== 0) return undefined;
        const pairTail = skip(from + 2);
        if (pairTail !== undefined && insns[pairTail] === step) {
          return {key:[args.rawWord,closure.rawWord].join(':'),tail:pairTail};
        }
        if (table?.opcode !== Opcode.DUPTABLE || table.a <= step.a + 2 || targets.has(table.pc)) return undefined;
        const tail=skip(from+3);
        if(tail===undefined || !leadsToStep(insns[tail]!,step))return undefined;
        return {key:[args.rawWord,closure.rawWord,table.rawWord].join(':'),tail};
      };
      const repeated=packet(repeatedAt);
      if(repeated)matching=candidates.filter(from=>{
        const first=packet(from);
        return first?.key===repeated.key && first.tail===repeated.tail;
      });
      else {
        const args = insns[repeatedAt]!, tail = skip(repeatedAt + 1);
        if (proto.isVararg && args.b >= 2 && args.a > step.a + 2 &&
            tail !== undefined && leadsToStep(insns[tail]!, step)) {
          matching = candidates.filter(from => insns[from]?.rawWord === args.rawWord &&
            skip(from + 1) === tail);
        }
      }
    } else if (insns[repeatedAt]?.opcode === Opcode.LOADK) {
      const closure = refClosureStore(repeatedAt, step);
      const match = closure ? refClosureStore : openFastCall;
      const repeated = closure ?? match(repeatedAt, step);
      matching = repeated ? candidates.filter(first => {
        const entry = match(first, step);
        // The close is part of the REF packet. If also duplicated, compare
        // it and prove the same real step, rather than requiring one PC
        // for a close whose operands and effects are otherwise identical.
        return entry?.key === repeated.key && (entry.tail === repeated.tail ||
          (closure !== undefined && sharesPeeledOpening(first, repeatedAt, step)));
      }) : candidates.filter(first => sharesPeeledOpening(first, repeatedAt, step) ||
        sameLiteralGuardOpening(first,repeatedAt,step) || sameInnerIteratorStart(first,repeatedAt,step));
    } else if (insns[repeatedAt]?.opcode === Opcode.DUPCLOSURE) {
      // The VM chooses the closure from this very same constant entry and
      // compares its environment to the current closure. Do not replace
      // the instruction with NEWCLOSURE or equate different template slots.
      const repeated = insns[repeatedAt]!;
      const template = proto.constants[repeated.d];
      const cachedPair = (from: number): string | undefined => {
        const take = (pos: number) => {
          const create = insns[pos], k = create && proto.constants[create.d];
          if (create?.opcode !== Opcode.DUPCLOSURE || create.a <= step.a + 2 ||
              k?.kind !== "closure" || !templateHasNoOpenRef(create)) return undefined;
          const count = prototypes[k.protoId]?.numUpvalues;
          if (count === undefined || count > 4) return undefined;
          const ops = insns.slice(pos + 1, pos + 1 + count);
          if (ops.length !== count || ops.some(i => i.opcode !== Opcode.CAPTURE ||
              i.capture?.type !== CaptureType.VAL || i.capture.source >= step.a || targets.has(i.pc))) return undefined;
          const next = skip(pos + 1 + count);
          return next === undefined ? undefined : {create, count, next, key: [create.rawWord, ...ops.map(i => i.rawWord)].join(":")};
        };
        const first = take(from), second = first && take(first.next);
        if (!first || !second || first.count === 0 || first.create.a === second.create.a ||
            insns[second.next] !== step) return undefined;
        const cfg = guardCfg ??= buildControlFlowGraph(proto);
        const block = cfg.blockOfPc.get(step.pc), exit = block === undefined ? undefined : cfg.blocks[block]!.fallthrough;
        const live = openingLiveness ??= computeLiveness(cfg);
        const regs = [first.create.a, second.create.a];
        if (exit === undefined || regs.some(reg => live.liveIn[exit]?.has(reg))) return undefined;
        return first.key + ":" + second.key;
      };
      const pair = cachedPair(repeatedAt);
      if (pair) {
        matching = candidates.filter(first => cachedPair(first) === pair);
      } else {
        if (template?.kind !== "closure" || prototypes[template.protoId]?.numUpvalues !== 0 ||
            repeated.a <= step.a + 2) continue;
        matching = candidates.filter(first => {
          const entry = insns[first]!;
          if (entry.rawWord !== repeated.rawWord) return false;
          if (sharesPeeledOpening(first, repeatedAt, step) &&
              templateHasNoOpenRef(entry) && templateHasNoOpenRef(repeated)) {
            // The cached value may be called inside the iteration, but
            // this wider entry proof does not infer bindings that escape
            // into the exhaustion continuation.
            const cfg = guardCfg ??= buildControlFlowGraph(proto);
            const blockId = cfg.blockOfPc.get(step.pc);
            const exit = blockId === undefined ? undefined : cfg.blocks[blockId]?.fallthrough;
            const live = openingLiveness ??= computeLiveness(cfg);
            if (exit !== undefined && !live.liveIn[exit]?.has(entry.a)) return true;
          }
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
      }
    } else if (insns[repeatedAt]?.opcode === Opcode.GETGLOBAL) {
      const repeated = calleeLookup(repeatedAt, step);
      matching = repeated ? candidates.filter(first => {
        const entry = calleeLookup(first, step);
        return entry?.key === repeated.key && entry.tail === repeated.tail;
      }) : candidates.filter(first => sharesPeeledOpening(first, repeatedAt, step));
    } else if (insns[repeatedAt]?.opcode === Opcode.MOVE) {
      const concatOpening = (from: number) => {
        const ops = insns.slice(from, from + 8);
        const [move, format, first, second, name, call, concat, final] = ops;
        const scalar = (i: DecodedInstruction | undefined) => i?.opcode === Opcode.LOADN || i?.opcode === Opcode.LOADK;
        if (move?.opcode !== Opcode.MOVE || move.a <= step.a + 2 || move.b >= step.a ||
            format?.opcode !== Opcode.LOADK || format.a !== move.a + 1 ||
            !scalar(first) || first!.a !== format.a + 2 || !scalar(second) || second!.a !== format.a + 3 ||
            name?.opcode !== Opcode.NAMECALL || name.a !== format.a || name.b !== format.a ||
            call?.opcode !== Opcode.CALL || call.a !== name.a || call.b !== 4 || call.c !== 2 ||
            concat?.opcode !== Opcode.CONCAT || concat.a !== move.b || concat.b !== move.a || concat.c !== call.a ||
            final?.opcode !== Opcode.LOADK || final.a !== move.a ||
            ops.slice(1).some(i => targets.has(i.pc)) || insns[skip(from + ops.length) ?? -1] !== step) return undefined;
        return ops.flatMap(i => [i.rawWord, i.aux]).join(":");
      };
      const concatenated = concatOpening(repeatedAt);
      const repeated = methodCall(repeatedAt, step);
      // A copied register can open a whole local argument/guard packet,
      // not just the special NAMECALL shape. The general matcher still
      // requires identical operations and the same ordered destinations.
      matching = concatenated !== undefined ? candidates.filter(first => concatOpening(first) === concatenated)
        : repeated ? candidates.filter(first => {
        const entry = methodCall(first, step);
        return entry?.key === repeated.key && entry.tail === repeated.tail;
      }) : candidates.filter(first => sharesPeeledOpening(first, repeatedAt, step, true));
    } else if (insns[repeatedAt]?.opcode === Opcode.MUL) {
      const refMutation = (from: number) => {
        const [multiply, create, capture, move] = insns.slice(from, from + 4);
        if (multiply?.opcode !== Opcode.MUL || multiply.a !== multiply.b ||
            multiply.a >= step.a || multiply.c !== step.a + 2 || create?.opcode !== Opcode.NEWCLOSURE ||
            create.a <= step.a + 2 || capture?.capture?.type !== CaptureType.REF ||
            capture.capture.source !== multiply.a ||
            prototypes[proto.childProtoIds[create.d] ?? -1]?.numUpvalues !== 1 ||
            move?.opcode !== Opcode.MOVE || move.b !== create.a || move.a <= step.a + 2 ||
            [create, capture, move].some(i => targets.has(i.pc))) return undefined;
        const tail = skip(from + 4);
        if (tail === undefined || !leadsToStep(insns[tail]!, step)) return undefined;
        return { tail, key: [multiply, create, capture, move].map(i => i.rawWord).join(":") };
      };
      const repeated = refMutation(repeatedAt);
      if (repeated) matching = candidates.filter(first => {
        const entry = refMutation(first);
        return entry?.key === repeated.key && entry.tail === repeated.tail;
      });
    } else if (insns[repeatedAt]?.opcode === Opcode.NAMECALL || insns[repeatedAt]?.opcode === Opcode.MULK ||
        insns[repeatedAt]?.opcode === Opcode.GETIMPORT || insns[repeatedAt]?.opcode === Opcode.LOADN ||
        insns[repeatedAt]?.opcode === Opcode.LOADB || insns[repeatedAt]?.opcode === Opcode.NEWTABLE ||
        insns[repeatedAt]?.opcode === Opcode.LENGTH || insns[repeatedAt]?.opcode === Opcode.DUPTABLE) {
      matching = candidates.filter(first => sharesPeeledOpening(first, repeatedAt, step) ||
        sameLiteralGuardOpening(first, repeatedAt, step) || sameInnerIteratorStart(first,repeatedAt,step));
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
    if (matching.length === 0 && insns[repeatedAt]?.opcode === Opcode.GETTABLE) {
      matching = candidates.filter(first => {
        const select = insns[first]!, prep = insns[first - 1]!;
        if ((select.opcode !== Opcode.JUMPIF && select.opcode !== Opcode.JUMPIFNOT) ||
            select.a >= step.a && select.a <= step.a + 2 ||
            !leadsToStep(prep, step)) return false;
        const taken = skip(index.get(select.jumpTarget!)), fall = skip(first + 1);
        if (taken === undefined || fall === undefined || taken === fall ||
            (taken !== repeatedAt && fall !== repeatedAt)) return false;
        // The selector itself is a register truth test. It need not be
        // invariant: both arms replay the same effectful indexed reads
        // in order before one common continuation that owns this latch.
        // Keep a differing operand, poll, or destination as a separate
        // entry rather than changing which arm a subsequent trip takes.
        const copy = taken === repeatedAt ? fall : taken;
        return insns[copy]?.opcode === Opcode.GETTABLE &&
          sharesPeeledOpening(copy, repeatedAt, step);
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
export function factorRefGuardArms(proto: Prototype, prototypes: readonly Prototype[]): Prototype {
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
    // If both arms open the same REF cell and immediately invoke the
    // allocated closure, keep each branch's initializer but share the
    // allocation. Later writes then still target that one physical cell.
    const end = b.instructions.length - (b.instructions.at(-1)?.opcode === Opcode.JUMP ? 1 : 0);
    let at = end - 4;
    while (at >= Math.max(0, end - 8) && b.instructions[at]?.opcode !== Opcode.NEWCLOSURE) at--;
    if (at >= 0 && end - at <= 8 && b.successors.length === 1) {
      const suffix = b.instructions.slice(at, end);
      const [closure, cap, move, call, ...post] = suffix;
      const target = pure(b.successors[0]);
      if (target !== undefined && closure && cap?.capture?.type === CaptureType.REF &&
          cap.capture.source !== closure.a && prototypes[proto.childProtoIds[closure.d] ?? -1]?.numUpvalues === 1 &&
          move?.opcode === Opcode.MOVE && move.b === closure.a && call?.opcode === Opcode.CALL &&
          call.a === move.a && call.b === 1 && call.c === 1 && !protectedWindow.has(closure.pc) &&
          suffix.slice(1).every(op => !protectedPc.has(op.pc)) &&
          post.every(op => op.opcode === Opcode.LOADK || op.opcode === Opcode.LOADN || op.opcode === Opcode.DIV)) {
        return {init: closure, key: ["ref-call", target, ...suffix.flatMap(op => [op.rawWord, op.aux])].join(":")};
      }
    }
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

/** Two distinct table field initializers can lead to the same open
 * append packet. Keep the initializers in their original branches. */
export function shareOpenListLanes(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length || !proto.isVararg ||
      !proto.instructions.some(i => i.opcode === Opcode.SETLIST && i.c === 0)) return proto;
  const cfg = buildControlFlowGraph(proto);
  const pinned = new Set<number>(), targets = new Set<number>();
  for (const insn of proto.instructions) {
    if (insn.jumpTarget === undefined) continue;
    targets.add(insn.jumpTarget);
    if (isFastCall(insn.opcode) || insn.opcode === Opcode.LOADB || insn.opcode === Opcode.FINCONSTRUCT)
      for (let pc = insn.pc; pc <= insn.jumpTarget; pc++) pinned.add(pc);
  }
  let code: Uint32Array | undefined;
  for (const join of cfg.blocks) {
    if (join.unreachable || join.predecessors.length !== 2) continue;
    const read = (id: number) => {
      const block = cfg.blocks[id]!;
      if (block.unreachable || block.successors.length !== 1 || block.successors[0] !== join.id) return undefined;
      const last = block.instructions.at(-1);
      if (last?.opcode === Opcode.JUMPX || last?.opcode === Opcode.JUMPBACK) return undefined;
      const jump = last?.opcode === Opcode.JUMP;
      const end = block.instructions.length - (jump ? 1 : 0);
      if (end < 7) return undefined;
      const packet = block.instructions.slice(end - 7, end);
      const [lookup, arg, pack, call, append, subscript, read] = packet;
      if (lookup?.opcode !== Opcode.GETGLOBAL || arg?.opcode !== Opcode.LOADK ||
          arg.a !== lookup.a + 1 || pack?.opcode !== Opcode.GETVARARGS || pack.b !== 0 || pack.a !== arg.a + 1 ||
          call?.opcode !== Opcode.CALL || call.a !== lookup.a || call.b !== 0 || call.c !== 0 ||
          append?.opcode !== Opcode.SETLIST || append.c !== 0 || append.a >= append.b || append.b >= call.a ||
          subscript?.opcode !== Opcode.LOADK || read?.opcode !== Opcode.GETTABLE ||
          read.b !== append.a || read.c !== subscript.a ||
          (jump && pinned.has(last!.pc)) || packet.some((op, n) => pinned.has(op.pc) || (n > 0 && targets.has(op.pc))))
        return undefined;
      return {lookup, jump, key: packet.flatMap(i => [i.rawWord, i.aux]).join(":")};
    };
    const a = read(join.predecessors[0]!), b = read(join.predecessors[1]!);
    if (!a || !b || a.jump === b.jump || a.key !== b.key) continue;
    const [copy, home] = a.jump ? [a.lookup, b.lookup] : [b.lookup, a.lookup];
    const distance = home.pc - copy.pc - 1;
    if (distance < -32768 || distance > 32767) continue;
    code ??= proto.code.slice();
    code[copy.pc] = encodeAd(Opcode.JUMP, 0, distance);
    code[copy.pc + 1] = encodeAbc(Opcode.NOP, 0, 0, 0);
  }
  if (!code) return proto;
  const origins = new Map(proto.instructions.map(i => [i.pc, i.originalPc ?? i.pc]));
  const instructions = decodeCodeStream(code, proto.constants.length);
  for (const i of instructions) i.originalPc = origins.get(i.pc) ?? i.pc;
  return {...proto, code, instructions};
}

/** Each arm may finish by allocating the very same shaped empty table.
 * Keep the original per-arm effects, and share only that allocation and
 * its identical scalar setup before the common constructor writes. */
export function factorPrivateConstructorArms(proto: Prototype): Prototype {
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
      const end = b.instructions.length - (jump ? 1 : 0);
      const key = b.instructions[end - 1];
      let setup = b.instructions.slice(end - 2, end);
      let fixedTail: {start: number; callee: number} | undefined;
      if (setup[0]?.opcode !== Opcode.NEWTABLE) {
        const fields = b.instructions.slice(end - 6, end);
        const [make, first, second, root, method, arg] = fields;
        // Keep the leading list fields with their identical receiver and
        // argument preparation, before the common open-result producer.
        if (make?.opcode === Opcode.NEWTABLE && first?.opcode === Opcode.LOADK &&
            second?.opcode === Opcode.LOADK && first.a > make.a && second.a === first.a + 1 &&
            root?.opcode === Opcode.GETGLOBAL && root.a === second.a + 1 &&
            method?.opcode === Opcode.GETTABLEKS && method.a === root.a && method.b === root.a &&
            arg?.opcode === Opcode.LOADK && arg.a === root.a + 1) {
          setup = fields;
          fixedTail = {start: first.a, callee: root.a};
        }
      }
      if (setup[0]?.opcode !== Opcode.NEWTABLE) {
        const expanded = b.instructions.slice(end - 4, end);
        const [make, root, method, arg] = expanded;
        if (make?.opcode !== Opcode.NEWTABLE || root?.opcode !== Opcode.GETGLOBAL ||
            method?.opcode !== Opcode.GETTABLEKS || method.a !== root.a || method.b !== root.a ||
            root.a === make.a || arg?.opcode !== Opcode.LOADK || arg.a !== root.a + 1) return undefined;
        setup = expanded;
      }
      const table = setup[0];
      if (table?.opcode !== Opcode.NEWTABLE || (key?.opcode !== Opcode.LOADK && key?.opcode !== Opcode.GETGLOBAL) ||
          key.a === table.a || setup.some((i, n) => pinned.has(i.pc) || (n > 0 && targets.has(i.pc))) ||
          (jump && (!last || pinned.has(last.pc)))) return undefined;
      return {table,key,jump,fixedTail, keyWords: setup.flatMap(i => [i.rawWord, i.aux]).join(":")};
    };
    const a=read(blocks[0]!), b=read(blocks[1]!);
    if (!a || !b || a.jump===b.jump || a.keyWords !== b.keyWords) continue;
    const [clone,shared]=a.jump?[a,b]:[b,a];
    if (shared.key.pc+shared.key.width!==join.startPc) continue;
    const reg=shared.table.a;
    if (shared.fixedTail) {
      const [call, list] = join.instructions;
      if (call?.opcode !== Opcode.CALL || call.a !== shared.fixedTail.callee || call.b !== 2 || call.c !== 0 ||
          list?.opcode !== Opcode.SETLIST || list.a !== reg || list.b !== shared.fixedTail.start || list.c !== 0) continue;
    }
    const first=join.instructions.find(i=>i.uses.includes(reg)||i.defs.includes(reg));
    const initializesList = first?.opcode === Opcode.SETLIST && first.a === reg;
    const initializesKey = shared.key.opcode === Opcode.LOADK && first?.opcode === Opcode.SETTABLE &&
      first.b === reg && first.c === shared.key.a;
    // The copied constant can also be an argument (or the receiver)
    // feeding the common multret producer, not just a keyed field index.
    if (!first || (!initializesList && !initializesKey)) continue;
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

/** Share identical open CALLs immediately before an open consumer. Keep
 * divergent argument setup on its original arm and fold a matching callee
 * move only when both sides already execute it. */
export function factorOpenArgumentEntries(proto: Prototype, prefixOnly=false, fixedConsumerOnly=false): Prototype {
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
    if (join.unreachable || consumer?.opcode !== Opcode.CALL || consumer.b !== 0 || pinned.has(consumer.pc) ||
        (fixedConsumerOnly && consumer.c === 0)) continue;
    const preds = join.predecessors.map(n => cfg.blocks[n]!).filter(b => !b.unreachable);
    if (preds.length !== 2 || preds.some(b => b.successors.length !== 1)) continue;
    const readSuffix = (b: typeof preds[number]) => {
      const last = b.instructions.at(-1);
      if (!last || last.opcode === Opcode.JUMPX || last.opcode === Opcode.JUMPBACK) return undefined;
      const jumps = last.opcode === Opcode.JUMP;
      const call = jumps ? b.instructions.at(-2) : last;
      const move = b.instructions.at(jumps ? -3 : -2);
      if (call?.opcode !== Opcode.CALL || call.c !== 0 || call.b === 0 ||
          call.a <= consumer.a || call.a <= highestRef ||
          (branchTargets.has(call.pc) && !(fixedConsumerOnly && !jumps && b.instructions.length===1)) ||
          pinned.has(call.pc) || (jumps && pinned.has(last.pc))) return undefined;
      const sameMove = move?.opcode === Opcode.MOVE && call.a === move.a &&
        move.b < move.a && !pinned.has(move.pc) ? move : undefined;
      const finalArgument = move?.opcode===Opcode.MOVE&&call.b===2&&move.a===call.a+1&&!pinned.has(move.pc);
      return {call, sameMove, jumps, finalArgument};
    };
    const a = readSuffix(preds[0]!), b = readSuffix(preds[1]!);
    if (!a || !b || a.jumps === b.jumps || a.call.rawWord !== b.call.rawWord) continue;
    const [clone, shared] = a.jumps ? [a, b] : [b, a];
    if (branchTargets.has(shared.call.pc)) {
      // Keep the already targeted producer. Redirect only the fallthrough
      // arm when both lanes are exactly the same call from the same split;
      // neither the truthiness probe nor earlier argument setup moves.
      const cloneBlock=preds.find(p=>p.instructions.includes(clone.call));
      const sharedBlock=preds.find(p=>p.instructions.includes(shared.call));
      if(cloneBlock?.instructions.length!==2 || sharedBlock?.instructions.length!==1 ||
          cloneBlock.predecessors.length!==1 || sharedBlock.predecessors.length!==1 ||
          cloneBlock.predecessors[0]!==sharedBlock.predecessors[0])continue;
      const guard=cfg.blocks[cloneBlock.predecessors[0]!]!.instructions.at(-1);
      if((guard?.opcode!==Opcode.JUMPIF&&guard?.opcode!==Opcode.JUMPIFNOT) ||
          guard.jumpTarget!==shared.call.pc || guard.pc+guard.width!==clone.call.pc)continue;
    }
    if (shared.call.pc + shared.call.width !== consumer.pc) continue;
    const shareMove = clone.sameMove && shared.sameMove && clone.sameMove.rawWord === shared.sameMove.rawWord;
    // Inputs need not be computed by identical prefixes. When the producer
    // starts directly at the consumer's argument base, share just the call
    // so that its open result is not reconstructed as a fixed scalar phi.
    // A fixed prefix in the outer call belongs to neither producer arm.
    // If both arms explicitly stage their one argument, jump only to the
    // common CALL, not either MOVE. The consumer keeps its prefix and arity.
    const prefixed = clone.call.a>consumer.a+1&&clone.finalArgument&&shared.finalArgument;
    // Fixed return arity is independent of open argument arity. Never
    // turn the inner producer into a scalar phi just because its consumer
    // returns fixed results. Keep both argument setups and use the common
    // producer immediately before the consumer. A fixed prefix is handled
    // by the existing, separately proved case.
    if(fixedConsumerOnly ? clone.call.a!==consumer.a+1 :
      prefixOnly ? !prefixed || shareMove : !shareMove&&(clone.call.a!==consumer.a+1||consumer.c!==0))continue;
    const shareSetup = !fixedConsumerOnly && shareMove;
    const source = shareSetup ? clone.sameMove! : clone.call;
    const destination = shareSetup ? shared.sameMove! : shared.call;
    const offset = destination.pc - source.pc - 1;
    if (offset < -32768 || offset > 32767) continue;
    const code = proto.code.slice();
    code[source.pc] = encodeAd(Opcode.JUMP, 0, offset);
    const instructions = decodeCodeStream(code, proto.constants.length);
    for (const [j,i] of instructions.entries()) i.originalPc = proto.instructions[j]!.originalPc ?? proto.instructions[j]!.pc;
    return {...proto, code,instructions};
  }
  return proto;
}

/** Keep the dynamic top from a copied producer at an open-call join.
 * Share the complete identical setup, not a scalar phi for its pack. */
export function factorCompleteOpenArgumentEntries(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length ||
      !proto.instructions.some(i => i.opcode === Opcode.CALL && i.b === 0)) return proto;
  const cfg = buildControlFlowGraph(proto), targets = new Set<number>(), pinned = new Set<number>();
  const protocolInterior = new Set<number>();
  let highestRef = -1;
  for (const i of proto.instructions) {
    if (i.capture?.type === CaptureType.REF) highestRef = Math.max(highestRef, i.capture.source);
    if (i.jumpTarget === undefined) continue;
    targets.add(i.jumpTarget);
    if (isFastCall(i.opcode) || i.opcode === Opcode.FINCONSTRUCT || i.opcode === Opcode.LOADB)
      for (let pc = i.pc; pc <= i.jumpTarget; pc++) {
        pinned.add(pc);
        if (pc !== i.jumpTarget || !isFastCall(i.opcode)) protocolInterior.add(pc);
      }
  }
  let code: Uint32Array | undefined;
  for (const join of cfg.blocks) {
    const call = join.instructions[0];
    if (join.unreachable || call?.opcode !== Opcode.CALL || call.b !== 0 ||
        pinned.has(call.pc)) continue;
    const preds = join.predecessors.map(id => cfg.blocks[id]!).filter(b => !b.unreachable);
    if (preds.length !== 2 || preds.some(b => b.successors.length !== 1)) continue;
    const read = (b: typeof preds[number]) => {
      const last = b.instructions.at(-1);
      if (!last || last.opcode === Opcode.JUMPX || last.opcode === Opcode.JUMPBACK) return undefined;
      const jump = last.opcode === Opcode.JUMP;
      const end = b.instructions.length - (jump ? 1 : 0);
      const pack = b.instructions[end - 1];
      const varargs = Boolean(proto.isVararg && pack?.opcode === Opcode.GETVARARGS && pack.b === 0);
      if (!pack || pack.a < call.a + 2 || (!varargs &&
          (pack.opcode !== Opcode.CALL || pack.b === 0 || pack.c !== 0))) return undefined;
      let start = -1;
      for (let at = end - 3; at >= Math.max(0, end - 13); at--) {
        const i = b.instructions[at]!;
        if ((i.opcode === Opcode.GETGLOBAL || i.opcode === Opcode.GETIMPORT) && i.a === call.a) {
          start = at;
          break;
        }
      }
      if (start < 0) return undefined;
      const ops = b.instructions.slice(start, end);
      const [callee, first] = ops;
      if (!callee || protocolInterior.has(callee.pc) || first?.opcode !== Opcode.LOADK || first.a !== call.a + 1 ||
          ops.some((i, n) => n !== 0 && (pinned.has(i.pc) || targets.has(i.pc))) ||
          (jump && pinned.has(last.pc)) || !noOpenReferenceWindow(cfg, highestRef, b.id, callee.pc, call.a)) return undefined;
      if (varargs ? ops.length !== 3 || pack.a !== call.a + 2 :
          !ops.slice(2, -1).every(i => i.a >= call.a + 2 &&
            (i.opcode === Opcode.MOVE || i.opcode === Opcode.LOADK || i.opcode === Opcode.LOADN ||
             i.opcode === Opcode.LOADNIL || i.opcode === Opcode.MINUS ||
             (i.opcode === Opcode.LOADB && i.c === 0)))) return undefined;
      const key = ops.flatMap(i => [i.rawWord, i.aux]).join(":");
      return {callee, pack, jump, key, id: b.id};
    };
    const a = read(preds[0]!), b = read(preds[1]!);
    if (!a || !b || a.key !== b.key || (!a.jump && !b.jump)) continue;
    const preferA = !a.jump || (b.jump && cfg.blocks[a.id]!.predecessors.length >= cfg.blocks[b.id]!.predecessors.length);
    const [clone, shared] = preferA ? [b, a] : [a, b];
    // A fastcall can land on the untouched shared callee. Nothing in
    // that lane is overwritten; the clone must still be free to redirect.
    if (pinned.has(clone.callee.pc)) continue;
    if (!shared.jump && shared.pack.pc + shared.pack.width !== call.pc) continue;
    const offset = shared.callee.pc - clone.callee.pc - 1;
    if (offset < -32768 || offset > 32767) continue;
    code ??= proto.code.slice();
    code[clone.callee.pc] = encodeAd(Opcode.JUMP, 0, offset);
    // GETGLOBAL occupied two words. Keep all remaining branch offsets
    // fixed and make its former auxiliary word an inert instruction.
    code[clone.callee.pc + 1] = encodeAbc(Opcode.NOP, 0, 0, 0);
  }
  if (!code) return proto;
  const originals = new Map(proto.instructions.map(i => [i.pc, i.originalPc ?? i.pc]));
  const instructions = decodeCodeStream(code, proto.constants.length);
  for (const i of instructions) i.originalPc = originals.get(i.pc) ?? i.pc;
  return {...proto, code, instructions};
}

/** The exact open GETVARARGS suffix on both incoming edges provides the
 * same VM top. Move it to a private packet with its consumer rather than
 * asking scalar SSA to merge an open pack. No branch prefix is moved. */
export function factorVarargConsumerJoin(proto: Prototype): Prototype {
  const end=proto.code.length, ops=proto.instructions;
  const last=ops.at(-1);
  if(!proto.isVararg||proto.locals.length||proto.feedback.length||
     !last||![Opcode.RETURN,Opcode.JUMP,Opcode.JUMPX,Opcode.JUMPBACK].includes(last.opcode)||
     ops.some(i=>i.jumpTarget===end)||
     !ops.some(i=>i.opcode===Opcode.GETVARARGS&&i.b===0)||
     !ops.some(i=>i.opcode===Opcode.CALL&&i.b===0)) return proto;
  const cfg=buildControlFlowGraph(proto), byPc=new Map(ops.map(i=>[i.pc,i]));
  const windows=ops.flatMap(i=>i.jumpTarget!==undefined&&
    (isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT)
    ? [[i.pc,i.jumpTarget] as const]:[]);
  const covered=(pc:number)=>windows.some(([a,b])=>a<=pc&&pc<=b);
  let code:Uint32Array|undefined;
  const appended:number[]=[], sources:DecodedInstruction[]=[];
  for(const join of cfg.blocks){
    const call=join.instructions[0];
    if(join.unreachable||join.predecessors.length!==2||call?.opcode!==Opcode.CALL||call.b!==0||covered(call.pc))continue;
    const next=byPc.get(call.pc+call.width);
    if(!next||covered(next.pc))continue;
    const tails=join.predecessors.map(id=>{
      const b=cfg.blocks[id]!, last=b.instructions.at(-1);
      if(b.unreachable||b.successors.length!==1||b.successors[0]!==join.id)return;
      const jump=last?.opcode===Opcode.JUMP && b.branch===join.id;
      if(jump ? covered(last!.pc) : b.fallthrough!==join.id)return;
      const i=jump?b.instructions.at(-2):last;
      return i?.opcode===Opcode.GETVARARGS&&i.b===0&&i.a>call.a&&!covered(i.pc)?i:undefined;
    });
    const [a,b]=tails;
    if(!a||!b||a.rawWord!==b.rawWord||appended.length>=30)continue;
    const entry=end+appended.length, route=entry-call.pc-1, resume=next.pc-entry-3;
    if(route< -32768||route>32767||resume< -32768||resume>32767)continue;
    code??=proto.code.slice();
    code[a.pc]=code[b.pc]=encodeAbc(Opcode.NOP,0,0,0);
    code[call.pc]=encodeAd(Opcode.JUMP,0,route);
    appended.push(a.rawWord,call.rawWord,encodeAd(Opcode.JUMP,0,resume));
    sources.push(a,call,next);
  }
  if(!code)return proto;
  const extended=new Uint32Array(end+appended.length);
  extended.set(code);extended.set(appended,end);
  const instructions=decodeCodeStream(extended,proto.constants.length);
  const original=new Map(ops.map(i=>[i.pc,i.originalPc??i.pc]));
  for(const i of instructions){
    const from=sources[i.pc-end];
    i.originalPc=from===undefined?original.get(i.pc):from.originalPc??from.pc;
  }
  const lineInfo:LineInfo|undefined=proto.lineInfo?{
    lineGapLog2:0,deltas:new Uint8Array(extended.length),
    absolute:Int32Array.from({length:extended.length},(_,pc)=>{
      const line=(at:number)=>lineAt(proto,sources[at-end]?.pc??at)??proto.lineDefined;
      return line(pc)-(pc===0?0:line(pc-1));
    }),
  }:undefined;
  return {...proto,code:extended,instructions,lineInfo};
}

/** A numeric step can revisit a dispatch guard whose operand was fixed in
 * that preparation and never changes on any route back to the step. Prove
 * the selected branch is exactly the first-trip entry; do not globally seed
 * or fold the real loop's guard. Other entries keep the original test. */
export function linkInvariantNumericGuard(proto: Prototype): Prototype {
  if (proto.locals.length || proto.feedback.length || !proto.instructions.some(i => i.opcode === Opcode.FORNLOOP)) return proto;
  const targetPcs = new Map(proto.instructions.map((i, n) => [i.pc, n]));
  const eligible = proto.instructions.some(i => {
    if (i.opcode !== Opcode.FORNLOOP) return false;
    const at = targetPcs.get(i.jumpTarget ?? -1) ?? -1;
    const op = proto.instructions[at];
    const opcode = op?.opcode === Opcode.LOADNIL || op?.opcode === Opcode.LOADN ||
      op?.opcode === Opcode.LOADK ? proto.instructions[at + 1]?.opcode : op?.opcode;
    return opcode === Opcode.JUMPIF || opcode === Opcode.JUMPIFNOT;
  });
  if (!eligible) return proto;
  const cfg = buildControlFlowGraph(proto), dom = computeDominators(cfg);
  const ordinary = (id: number): number | undefined => {
    const seen = new Set<number>();
    while (!seen.has(id) && seen.size < 8) {
      const b = cfg.blocks[id]!;
      if (b.successors.length !== 1 || !b.instructions.every(i =>
        i.opcode === Opcode.NOP || i.opcode === Opcode.JUMP)) return id;
      seen.add(id);
      id = b.successors[0]!;
    }
    return undefined;
  };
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
    const testBlock = cfg.blocks[block.branch]!, test = testBlock.instructions.at(-1);
    const reset = testBlock.instructions.length === 2 ? testBlock.instructions[0] : undefined;
    if (!test || testBlock.instructions.length > 2 ||
        (reset && (reset.a === test.a || pinned.has(reset.pc) ||
          (reset.opcode !== Opcode.LOADNIL && reset.opcode !== Opcode.LOADN && reset.opcode !== Opcode.LOADK))) ||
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
      const selected = direction ? testBlock.branch : testBlock.fallthrough;
      if (firstTrip === undefined || selected === undefined || direction === undefined) continue;
      if (!reset) {
        if (selected !== firstTrip) continue;
      } else {
        // The first trip can already go to the selected body after the
        // identical scratch reset. Keep that write on every iteration.
        const initial = cfg.blocks[firstTrip]!;
        const copy = initial.instructions[0];
        const body = ordinary(selected);
        if (body === undefined || initial.instructions.length !== 1 || copy?.rawWord !== reset.rawWord ||
            copy.aux !== reset.aux || pinned.has(copy.pc) || initial.successors.length !== 1 ||
            body !== ordinary(initial.successors[0]!)) continue;
      }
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

function resultOf(insn: DecodedInstruction, facts: FactReader, proto: Prototype, allowUnordered = false,
  freshTableTruth = false): Known {
  switch (insn.opcode) {
    case Opcode.LOADNIL: return null;
    case Opcode.LOADB: return insn.b !== 0;
    case Opcode.LOADN: return insn.d;
    case Opcode.LOADK: case Opcode.LOADKX: return constant(proto.constants[insn.constantIndex!]);
    case Opcode.NEWTABLE: return freshTableTruth ? allocatedTableTruth : unknown;
    case Opcode.MOVE: {
      const b = facts.get(insn.b);
      return b === undefined ? unknown : b;
    }
    case Opcode.NOT: {
      const b = facts.get(insn.b);
      return b === undefined ? unknown : !truthy(b);
    }
    case Opcode.MINUS: {
      const b = facts.get(insn.b);
      return b === numericJoin ? numericJoin : typeof b === "number" ? -b : unknown;
    }
    case Opcode.AND: case Opcode.OR: {
      const b = facts.get(insn.b);
      if (b === undefined) return unknown;
      if (truthy(b) === (insn.opcode === Opcode.OR)) return b;
      const c = facts.get(insn.c);
      return c === undefined ? unknown : c;
    }
    case Opcode.DIV: {
      const b = facts.get(insn.b), c = facts.get(insn.c);
      if (typeof b !== "number" || typeof c !== "number") return unknown;
      const quotient = b / c;
      // Retain the original control-flow shape for unordered quotient
      // values; downstream recovery also consumes these facts.
      return !allowUnordered && Number.isNaN(quotient) ? unknown : quotient;
    }
    case Opcode.ADD: case Opcode.SUB: case Opcode.MUL: {
      const b = facts.get(insn.b), c = facts.get(insn.c);
      if ((b === numericJoin && (c === numericJoin || typeof c === "number")) ||
          (c === numericJoin && typeof b === "number")) return numericJoin;
      if (typeof b !== "number" || typeof c !== "number") return unknown;
      return insn.opcode === Opcode.ADD ? b + c : insn.opcode === Opcode.SUB ? b - c : b * c;
    }
    default: return unknown;
  }
}

function branchOf(insn: DecodedInstruction, facts: FactReader, proto: Prototype): boolean | undefined {
  const a = facts.get(insn.a);
  if (a === undefined) return undefined;
  switch (insn.opcode) {
    case Opcode.JUMPIF: return truthy(a);
    case Opcode.JUMPIFNOT: return !truthy(a);
    case Opcode.JUMPIFEQ: case Opcode.JUMPIFNOTEQ: {
      const b = facts.get(insn.aux!);
      if (b === undefined || typeof a==="symbol" || typeof b==="symbol") return undefined;
      const equal = a === b;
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
      if (b === unknown || typeof a==="symbol") return undefined;
      const equal = a === b;
      return (insn.aux! & 0x80000000) !== 0 ? !equal : equal;
    }
    default: return undefined;
  }
}

function transfer(insn: DecodedInstruction, facts: FactTransfer, proto: Prototype, captured: ReadonlySet<number>, allowUnordered = false, freshTableTruth = false): void {
  const result = resultOf(insn, facts, proto, allowUnordered, freshTableTruth);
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

// An executable-edge constant propagation. Incoming states only lose facts as
// additional predecessors become executable; unknown branches retain both arms.
function constantsAt(proto: Prototype, joinedDivisions?: ReadonlySet<number>, retainNumericJoin = false,
  freshTableTruth = false, numericTruthQueries?: Map<number, number>): Map<number, Facts> {
  const insns = proto.instructions, byPc = new Map<number, number>();
  for (let i = 0; i < insns.length; i++) byPc.set(insns[i]!.pc, i);
  // An immediately consumed empty allocation has no alias, keys, or
  // metatable. Follow only a unique, ordinary incoming path through
  // layout adapters; no operation may publish or populate the table.
  const freshEmptyLengths = new Set<number>();
  if (insns.some(i => i.opcode === Opcode.LENGTH) && insns.some(i => i.opcode === Opcode.NEWTABLE)) {
    const parents = new Map<number, DecodedInstruction[]>();
    for (const [at, op] of insns.entries()) {
      const targets = successors(op, insns[at + 1]?.pc);
      if (isFastCall(op.opcode) && op.jumpTarget !== undefined) targets.push(op.jumpTarget);
      for (const dest of new Set(targets)) {
        const list = parents.get(dest);
        if (list) list.push(op);
        else parents.set(dest, [op]);
      }
    }
    for (const length of insns) {
      if (length.opcode !== Opcode.LENGTH) continue;
      let pc = length.pc;
      for (let depth = 0; pc > 0 && depth < 8; depth++) {
        const incoming = parents.get(pc);
        if (incoming?.length !== 1) break;
        const prev = incoming[0]!;
        if (prev.opcode === Opcode.NEWTABLE && prev.a === length.b) freshEmptyLengths.add(length.pc);
        if (prev.opcode !== Opcode.JUMP && prev.opcode !== Opcode.NOP) break;
        pc = prev.pc;
      }
    }
  }
  // An unreachable numeric step can still carry a preparation's structural
  // exit through a locally constant guard. Analyze those marker paths with
  // no incoming facts as well. Extra unknown entries can only lose proofs;
  // actual reachability is still computed from the real function entry.
  const entries = [...new Set([insns[0]!.pc, ...insns.filter(insn => insn.opcode === Opcode.FORNLOOP).map(insn => insn.pc)])];
  const incoming = new Map<number, Facts>(entries.map(pc => [pc, new Map()]));
  const captured = new Set(insns.filter(insn => insn.capture?.type === CaptureType.REF).map(insn => insn.capture!.source));
  const work = [...entries], queued = new Set(work);
  // Reuse a short-lived delta on large states when the successor already
  // has its own map. The delta never becomes an incoming state.
  const writes = new Map<number, Known>();
  let overlayBase: Facts;
  const overlay: FactTransfer = {
    get(register) {
      const value = writes.get(register);
      // Luau nil is null; tombstones must not mask that actual fact.
      return value === unknown ? undefined : value === undefined ? overlayBase.get(register) : value;
    },
    *keys() {
      for (const register of overlayBase.keys()) if (writes.get(register) !== unknown) yield register;
      for (const [register, value] of writes) if (value !== unknown && !overlayBase.has(register)) yield register;
    },
    delete(register) { writes.set(register, unknown); },
    set(register, value) { writes.set(register, value); },
  };
  let cursor = 0;
  // A bounded optimization may decline without changing reconstruction.
  let budget = Math.max(10000, insns.length * 256);
  while (cursor < work.length && --budget >= 0) {
    const pc = work[cursor++]!; queued.delete(pc);
    const index = byPc.get(pc)!;
    const inputs = incoming.get(pc)!;
    const query = numericTruthQueries?.get(pc);
    if (query !== undefined) {
      const value = inputs.get(query);
      // Once a reached input lacks a numeric fact, predecessor meets can
      // never introduce one there. Only a number can widen to numericJoin.
      if (typeof value !== "number" && value !== numericJoin) {
        numericTruthQueries!.delete(pc);
        if (numericTruthQueries!.size === 0) return new Map();
      }
    }
    const insn = insns[index]!;
    const decision = branchOf(insn, inputs, proto);
    const edges=successors(insn,insns[index+1]?.pc,decision);
    const fastEdge=(retainNumericJoin || freshTableTruth) && isFastCall(insn.opcode) ? insn.jumpTarget : undefined;
    // The successful builtin path skips the fallback setup. The enhanced
    // type lattice must not assume writes from that skipped arm dominate.
    if (fastEdge!==undefined && !edges.includes(fastEdge)) edges.push(fastEdge);
    const onlyEdge = edges.length === 1 ? edges[0] : undefined;
    // A self edge would mutate the overlay's source during the meet.
    // New destinations, forks, FASTCALL and window writes keep their copies.
    const useOverlay = inputs.size >= 24 && onlyEdge !== undefined && onlyEdge !== pc &&
      byPc.has(onlyEdge) && incoming.has(onlyEdge) && fastEdge === undefined &&
      !insn.call && !(insn.opcode === Opcode.GETVARARGS && insn.b === 0);
    const owned = useOverlay ? undefined : new Map(inputs);
    if (useOverlay) {
      writes.clear();
      overlayBase = inputs;
    }
    const state = owned ?? overlay;
    transfer(insn, state, proto, captured, joinedDivisions?.has(insn.pc), freshTableTruth);
    if (freshEmptyLengths.has(insn.pc)) state.set(insn.a, 0);
    for (const target of edges) {
      if (!byPc.has(target)) continue;
      let fastState: Facts | undefined;
      if (fastEdge===target) {
        fastState=new Map();
        // The optimized builtin can skip fallback writes entirely. Carry
        // only previously known table slots below the CALL window, with
        // no REF cell through which user code can replace the value.
        const continuation=byPc.get(target);
        const call=continuation===undefined?undefined:insns[continuation-1];
        if(freshTableTruth && call?.call) for(const [reg,value] of owned!) {
          if(reg<call.a && value===allocatedTableTruth && !captured.has(reg))fastState.set(reg,value);
        }
      }
      const edgeState = fastState ?? state;
      const previous = incoming.get(target);
      let changed = previous === undefined;
      // With a single successor this freshly constructed map has no other
      // owner. A join may mutate it later, so multiple edges still copy.
      if (previous === undefined) {
        // A new target always uses the materialized path.
        const facts = fastState ?? owned!;
        incoming.set(target, edges.length === 1 ? facts : new Map(facts));
      }
      else for (const [register, value] of previous) {
        const incomingValue=edgeState.get(register);
        if (incomingValue!==undefined && same(value,incomingValue)) continue;
        if (retainNumericJoin && (typeof value==="number" || value===numericJoin) &&
            (typeof incomingValue==="number" || incomingValue===numericJoin)) {
          if(value!==numericJoin) { previous.set(register,numericJoin); changed=true; }
        } else { previous.delete(register); changed=true; }
      }
      if (changed && !queued.has(target)) { work.push(target); queued.add(target); }
    }
  }
  return budget < 0 ? new Map() : incoming;
}

/** A large, strictly linear fixed-arity packet has one incoming state per
 * instruction and no merge. Consume facts at the use site, then solve the
 * same dead-result transfer once backwards instead of building two worklists. */
function linearSurvivors(proto: Prototype): DecodedInstruction[] | undefined {
  const ops = proto.instructions;
  if (ops.length < 1024 || ops.at(-1)?.opcode !== Opcode.RETURN) return;
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]!;
    if (op.jumpTarget !== undefined) return;
    switch (op.opcode) {
      case Opcode.RETURN: if (i !== ops.length - 1 || op.b === 0) return; break;
      case Opcode.CALL: if (op.b === 0 || op.c === 0) return; break;
      case Opcode.SETLIST: if (op.c === 0) return; break;
      case Opcode.LOADB: if (op.c !== 0) return; break;
      case Opcode.NOP: case Opcode.MOVE: case Opcode.LOADNIL: case Opcode.LOADN:
      case Opcode.LOADK: case Opcode.LOADKX: case Opcode.MINUS: case Opcode.ADD:
      case Opcode.SUB: case Opcode.MUL: case Opcode.DIV: case Opcode.MOD:
      case Opcode.NEWTABLE: case Opcode.GETTABLE:
        break;
      default: return;
    }
  }
  // The allowlist cannot capture a register or consume an open result.
  const facts: Facts = new Map();
  const pure = new Uint8Array(ops.length), instructions = [...ops];
  const debugByRegister = new Map<number, Prototype["locals"][number][]>();
  for (const local of proto.locals) {
    const intervals = debugByRegister.get(local.register) ?? [];
    intervals.push(local);
    debugByRegister.set(local.register, intervals);
  }
  const debugVisible = (register: number, pc: number): boolean =>
    debugByRegister.get(register)?.some(local => local.startPc <= pc && pc <= local.endPc) ?? false;
  const int = (value: Known | undefined): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) && !Object.is(value, -0);
  for (let i = 0; i < ops.length; i++) {
    let op = ops[i]!;
    let folded: number | undefined;
    if (op.opcode === Opcode.MINUS || op.opcode === Opcode.ADD || op.opcode === Opcode.SUB || op.opcode === Opcode.MOD) {
      const lhs = facts.get(op.b), rhs = facts.get(op.c);
      if (int(lhs)) {
        if (op.opcode === Opcode.MINUS && lhs !== 0) folded = -lhs;
        else if (int(rhs)) {
          if (op.opcode === Opcode.ADD) folded = lhs + rhs;
          if (op.opcode === Opcode.SUB) folded = lhs - rhs;
          // Exact nonnegative integer remainder only.
          if (op.opcode === Opcode.MOD && lhs >= 0 && lhs <= 0x7fffffff && rhs > 0 && rhs <= 0x7fffffff) {
            folded = lhs % rhs;
          }
        }
      }
    }
    if (int(folded) && folded >= -32768 && folded <= 32767 &&
        !debugVisible(op.a, op.pc) && !op.uses.some(register => debugVisible(register, op.pc))) {
      // LOADN and these arithmetic instructions are one word.
      op = { ...op, opcode: Opcode.LOADN, mnemonic: "LOADN", rawWord: encodeAd(Opcode.LOADN, op.a, folded),
        d: folded, uses: [] };
      instructions[i] = op;
    }
    // No captured register can be invalidated by a call or metamethod in
    // this proven linear packet. Reuse the result for purity and transfer.
    const result = resultOf(op, facts, proto);
    if (op.defs.length === 1 && (op.opcode === Opcode.MOVE || result !== unknown)) pure[i] = 1;
    if (op.call) {
      for (const register of facts.keys()) if (register >= op.a) facts.delete(register);
    }
    for (const register of op.defs) facts.delete(register);
    if (result !== unknown) facts.set(op.a, result);
  }
  const live: boolean[] = [], kept: DecodedInstruction[] = [];
  for (let i = ops.length - 1; i >= 0; i--) {
    const op = instructions[i]!;
    if (pure[i] && !live[op.a]) continue;
    for (const reg of op.defs) live[reg] = false;
    for (const reg of op.uses) live[reg] = true;
    if (op.opcode !== Opcode.NOP) kept.push(op);
  }
  return kept.reverse();
}

/** Remove only dead register computations proved free of heap/frame effects.
 * Open argument/result windows participate in liveness, as do REF captures.
 */
function deadResults(proto: Prototype, insns: DecodedInstruction[], facts: Map<number, Facts>, joinedDivisions?: ReadonlySet<number>): Set<number> {
  const byPc = new Map(insns.map((insn, index) => [insn.pc, index]));
  const openTails = openTailsAt(insns);
  const captured = new Set(insns.filter(insn => insn.capture?.type === CaptureType.REF).map(insn => insn.capture!.source));
  const pure = insns.map(insn => insn.defs.length === 1 && !captured.has(insn.a) && insn.jumpTarget === undefined &&
    (resultOf(insn, facts.get(insn.pc) ?? new Map(), proto, joinedDivisions?.has(insn.pc)) !== unknown ||
      insn.opcode === Opcode.MOVE || insn.opcode === Opcode.NOT || insn.opcode === Opcode.AND || insn.opcode === Opcode.OR));
  const edges = insns.map((insn, index) => successors(insn, insns[index + 1]?.pc)
    .map(pc => byPc.get(pc)).filter((id): id is number => id !== undefined));
  const predecessors = insns.map(() => [] as number[]);
  edges.forEach((targets, id) => targets.forEach(target => predecessors[target]!.push(id)));
  if (insns.length >= 1024 && proto.maxStackSize <= 256) {
    const words = deadResultWordCount(proto, insns, openTails);
    if (words !== 0) return deadResultsBitset(proto, insns, pure, edges, predecessors, openTails, words);
  }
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

/** Narrow the dense representation, not the known live-register set.
 * Debug-stripped and transformed prototypes can still name explicit slots
 * above the nominal open-window bound; include those too. */
function deadResultWordCount(
  proto: Prototype, insns: readonly DecodedInstruction[], openTails: ReadonlyMap<number, number | undefined>,
): number {
  let last = Math.max(proto.maxStackSize - 1, 0);
  for (const insn of insns) {
    for (const reg of insn.uses) {
      if (!Number.isInteger(reg) || reg < 0 || reg >= 256) return 0;
      if (reg > last) last = reg;
    }
    for (const reg of insn.defs) {
      if (!Number.isInteger(reg) || reg < 0 || reg >= 256) return 0;
      if (reg > last) last = reg;
    }
  }
  for (const tail of openTails.values()) {
    if (tail === undefined) continue;
    if (!Number.isInteger(tail) || tail < 0 || tail >= 256) return 0;
    if (tail > last) last = tail;
  }
  return (last >>> 5) + 1;
}

/** Keep the same transfer, queue order and budget as the sparse path. */
function deadResultsBitset(
  proto: Prototype, insns: readonly DecodedInstruction[], pure: readonly boolean[],
  edges: readonly number[][], predecessors: readonly number[][], openTails: ReadonlyMap<number, number | undefined>,
  words: number,
): Set<number> {
  const live = new Uint32Array(insns.length * words), out = new Uint32Array(words);
  const work = insns.map((_, id) => id).reverse(), queued = new Uint8Array(insns.length).fill(1);
  const dead = new Set<number>();
  let cursor = 0, budget = Math.max(10000, insns.length * 256);
  while (cursor < work.length && --budget >= 0) {
    const id = work[cursor++]!;
    queued[id] = 0;
    const insn = insns[id]!;
    const targets = edges[id]!;
    if (targets.length === 0) out.fill(0);
    else {
      const offset = targets[0]! * words;
      for (let i = 0; i < words; i++) out[i] = live[offset + i]!;
    }
    for (let j = 1; j < targets.length; j++) {
      const offset = targets[j]! * words;
      for (let i = 0; i < words; i++) out[i] = out[i]! | live[offset + i]!;
    }
    if (pure[id] && !(out[insn.a >>> 5]! & (1 << (insn.a & 31)))) dead.add(insn.pc);
    else {
      dead.delete(insn.pc);
      const openResults = insn.call?.resultCount === "multret" || (insn.opcode === Opcode.GETVARARGS && insn.b === 0);
      if (!openResults) for (const reg of insn.defs) out[reg >>> 5] = out[reg >>> 5]! & ~(1 << (reg & 31));
      for (const reg of insn.uses) out[reg >>> 5] = out[reg >>> 5]! | (1 << (reg & 31));
      const start = insn.call?.argumentCount === "multret" ? insn.a :
        insn.opcode === Opcode.RETURN && insn.b === 0 ? insn.a :
        insn.opcode === Opcode.SETLIST && insn.c === 0 ? insn.b : undefined;
      if (start !== undefined) {
        const tail = openTails.get(insn.pc);
        const end = tail !== undefined && tail >= start ? tail + 1 : proto.maxStackSize;
        // Merge the same half-open interval by words. Avoid 32 JS indexed
        // writes for every full word every time a loop predecessor revisits.
        if (start < end) {
          const first = start >>> 5, last = (end - 1) >>> 5;
          const low = 0xffffffff << (start & 31);
          const high = 0xffffffff >>> (31 - ((end - 1) & 31));
          if (first === last) out[first] = out[first]! | (low & high);
          else {
            out[first] = out[first]! | low;
            for (let word = first + 1; word < last; word++) out[word] = 0xffffffff;
            out[last] = out[last]! | high;
          }
        }
      }
    }
    const offset = id * words;
    let changed = false;
    for (let i = 0; i < words; i++) {
      if (live[offset + i] !== out[i]) {
        live[offset + i] = out[i]!;
        changed = true;
      }
    }
    if (changed) for (const previous of predecessors[id]!) {
      if (!queued[previous]) {
        work.push(previous);
        queued[previous] = 1;
      }
    }
  }
  return budget < 0 ? new Set() : dead;
}

/** A repeated entry with matching native lookup operands and a distinct
 * retest of the same numeric index can still be recognized after layout.
 * Other shared targets provide no such packet evidence. Never bypass a
 * poll while locating the first packet. */
export function hasRepeatedNumericLookupTruth(
  original:readonly DecodedInstruction[], pcToIndex:ReadonlyMap<number,number>,
  at:number, base:number, insn:DecodedInstruction,
):boolean{
  if(insn.opcode!==Opcode.JUMPIFNOT||insn.a!==base+2||insn.jumpTarget===undefined||
     !original.some(i=>i.opcode===Opcode.FORNLOOP&&i.a===base&&i.jumpTarget===insn.jumpTarget))return false;
  const warmAt=pcToIndex.get(insn.jumpTarget);
  let coldAt:number|undefined=at+1;
  const seen=new Set<number>();
  while(coldAt!==undefined&&seen.size<8&&!seen.has(coldAt)){
    seen.add(coldAt);
    const cold:DecodedInstruction|undefined=original[coldAt];
    if(cold?.opcode===Opcode.JUMP&&cold.jumpTarget!==undefined)coldAt=pcToIndex.get(cold.jumpTarget);
    else if(cold?.opcode===Opcode.NOP)coldAt++;
    else break;
  }
  if(warmAt===undefined||coldAt===undefined||warmAt===coldAt)return false;
  const [warmRead,warmField,warmGuard]=original.slice(warmAt,warmAt+3);
  const [coldRead,coldField]=original.slice(coldAt,coldAt+2);
  return warmRead?.opcode===Opcode.GETTABLE&&warmRead.c===insn.a&&
    warmField?.opcode===Opcode.GETTABLEKS&&warmField.b===warmRead.a&&
    warmRead.a!==insn.a&&warmField.a!==insn.a&&
    warmGuard?.opcode===insn.opcode&&warmGuard.a===insn.a&&
    warmRead.rawWord===coldRead?.rawWord&&warmField.rawWord===coldField?.rawWord&&
    warmField.aux===coldField?.aux;
}

/**
 * Cheap rejection for the optional fresh-table truth analysis. Search
 * backwards for a possible NEWTABLE reaching the tested slot, without
 * pruning conditional edges or relying on captures staying unchanged.
 * A possible source or a budget cutoff always runs the full proof.
 */
function mayReachFreshTable(
  code: readonly DecodedInstruction[], incoming: ReadonlyMap<number, readonly number[]>,
  index: number, register: number,
): boolean {
  const pending: Array<[number, number]> = [[index, register]];
  const seen = new Set<number>();
  let budget = 384;
  while (pending.length) {
    const [at, reg] = pending.pop()!;
    // All operands of NEWTABLE/MOVE/AND/OR are byte-sized VM slots.
    const key = at * 256 + reg;
    if (seen.has(key)) continue;
    if (--budget < 0) return true;
    seen.add(key);
    const parents = incoming.get(code[at]!.pc) ?? [];
    const previous = code[at - 1];
    const fallthrough = previous !== undefined && previous.opcode !== Opcode.RETURN && !unconditional(previous);
    for (let i = 0; i < parents.length + Number(fallthrough); i++) {
      const parent = i < parents.length ? parents[i]! : at - 1;
      const op = code[parent]!;
      if ((op.call || (op.opcode === Opcode.GETVARARGS && op.b === 0)) && reg >= op.a) continue;
      // Only these transfers can introduce or copy allocatedTableTruth.
      if (op.a === reg) {
        if (op.opcode === Opcode.NEWTABLE) return true;
        if (op.opcode === Opcode.MOVE) { pending.push([parent, op.b]); continue; }
        if (op.opcode === Opcode.AND || op.opcode === Opcode.OR) {
          pending.push([parent, op.b], [parent, op.c]);
          continue;
        }
      }
      if (!op.defs.includes(reg)) pending.push([parent, reg]);
    }
  }
  // Synthetic analysis entries start with empty facts; neither they nor a
  // source-free cycle can introduce this marker.
  return false;
}

function normalizePrototype(proto: Prototype, prototypes: readonly Prototype[], allocationSuffixesOnly = false): Prototype {
  if (proto.instructions.length === 0) return proto;
  // The allocation pass is a factoring-only cleanup of the already
  // normalized graph. Do not use it as another round of constant/DCE proofs.
  // A joined lane may set both operands to zero and immediately test
  // its quotient for truth. Admit a numeric unordered fact only for that
  // exact shape; a live quotient is still emitted as the original DIV.
  let joinedDivisions: Set<number> | undefined;
  if (!allocationSuffixesOnly && proto.instructions.some((i, n) => i.opcode === Opcode.DIV &&
      [Opcode.JUMPIF, Opcode.JUMPIFNOT].includes(proto.instructions[n + 1]?.opcode ?? Opcode.NOP))) {
    const graph = buildControlFlowGraph(proto);
    for (const b of graph.blocks) {
      const [div, test] = b.instructions;
      if (b.predecessors.length >= 2 && div?.opcode === Opcode.DIV && test?.a === div.a &&
          (test.opcode === Opcode.JUMPIF || test.opcode === Opcode.JUMPIFNOT)) {
        (joinedDivisions ??= new Set()).add(div.pc);
      }
    }
  }
  const linearKept = allocationSuffixesOnly ? undefined : linearSurvivors(proto);
  if (linearKept !== undefined) {
    // The linear proof excludes branches, landing bundles and early returns.
    // Every original instruction was reachable. Keep the same surviving
    // words without building edge, reachability or pinned-target indices.
    return rebuildLinearPrototype(proto, linearKept);
  }

  const facts = allocationSuffixesOnly ? undefined : constantsAt(proto, joinedDivisions);
  if (facts?.size === 0) return proto;
  const original = proto.instructions;
  let numericFacts: Map<number,Facts>|undefined;
  let tableFacts: Map<number,Facts>|undefined;
  let markerIncoming: Map<number, number[]> | undefined;
  // Only request the extra truth proof for a vararg table-construction
  // lane. Keep the allocation and its identity; simplify only VM truth
  // tests, including copies on shuffled paths to the open SETLIST.
  const openVarargTable=facts!==undefined && proto.isVararg && proto.locals.length===0 && proto.feedback.length===0 &&
    original.some(i=>i.opcode===Opcode.NEWTABLE) && original.some(i=>i.opcode===Opcode.SETLIST && i.c===0);
  const numericCandidates = new Set(proto.locals.length === 0 && proto.feedback.length === 0 &&
    original.some(i=>i.opcode===Opcode.JUMPBACK) ? original.flatMap((i,n)=>{
      const move=original[n-1];
      return (i.opcode===Opcode.JUMPIF || i.opcode===Opcode.JUMPIFNOT) &&
        move?.opcode===Opcode.MOVE && move.a===i.a ? [i.pc] : [];
    }) : []);
  // FORNPREP validates or converts its three control slots before entering
  // the first trip. A direct truth test on the index therefore has one
  // outcome, but only if no branch can enter it without that preparation.
  // Keep the prep (including its zero-trip exit and conversion errors).
  let directTargets: Set<number> | undefined;
  let pcToIndex: Map<number, number> | undefined;
  const noFacts: FactReader = new Map<number, Scalar>();
  const rewritten = (facts === undefined ? [...original] : original.map((insn, at) => {
    let decision = insn.jumpTarget === undefined ? undefined : branchOf(insn, facts.get(insn.pc) ?? noFacts, proto);
    const prep = original[at - 1];
    if (decision === undefined && !proto.locals.length && !proto.feedback.length &&
        (insn.opcode === Opcode.JUMPIF || insn.opcode === Opcode.JUMPIFNOT) &&
        prep?.opcode === Opcode.FORNPREP && insn.a === prep.a + 2) {
      directTargets ??= new Set(original.flatMap(i => i.jumpTarget === undefined ? [] : [i.jumpTarget]));
      // Keep only independently identified evidence for a later exact
      // lane rejoin, not every target that happens to repeat.
      pcToIndex ??= new Map(original.map((op,i)=>[op.pc,i]));
      const pairedLookup = hasRepeatedNumericLookupTruth(original,pcToIndex,at,prep.a,insn);
      if (!directTargets.has(insn.pc) && !pairedLookup) decision = insn.opcode === Opcode.JUMPIF;
    }
    if(decision===undefined && numericCandidates.has(insn.pc)) {
      if (!numericFacts) {
        let queries: Map<number, number> | undefined;
        if (original.length >= 4096) {
          // This caller only asks about these later guards, not the full
          // enhanced lattice. Leave all other constantsAt callers intact.
          queries = new Map();
          const empty: Facts = new Map();
          for (let i = at; i < original.length; i++) {
            const candidate = original[i]!;
            if (numericCandidates.has(candidate.pc) &&
                branchOf(candidate, facts.get(candidate.pc) ?? empty, proto) === undefined) {
              queries.set(candidate.pc, candidate.a);
            }
          }
        }
        numericFacts = constantsAt(proto, joinedDivisions, true, false, queries);
      }
      if(numericFacts.get(insn.pc)?.get(insn.a)===numericJoin) decision=insn.opcode===Opcode.JUMPIF;
    }
    if(decision===undefined && openVarargTable &&
      (insn.opcode===Opcode.JUMPIF || insn.opcode===Opcode.JUMPIFNOT)) {
      if (!tableFacts) {
        if (!markerIncoming) {
          // Include FASTCALL targets, not just ordinary branch destinations.
          markerIncoming = new Map();
          for (const [index, op] of original.entries()) {
            if (op.jumpTarget === undefined) continue;
            const parents = markerIncoming.get(op.jumpTarget);
            if (parents) parents.push(index);
            else markerIncoming.set(op.jumpTarget, [index]);
          }
        }
        if (mayReachFreshTable(original, markerIncoming, at, insn.a)) {
          tableFacts = constantsAt(proto, joinedDivisions, false, true);
        }
      }
      if (tableFacts?.get(insn.pc)?.get(insn.a) === allocatedTableTruth) decision = insn.opcode === Opcode.JUMPIF;
    }
    if (decision !== undefined) {
      if (decision) return { ...insn, opcode: Opcode.JUMP, rawWord: encodeAd(Opcode.JUMP, 0, 0), width: 1, aux: undefined, uses: [], defs: [] };
      return { ...insn, opcode: Opcode.NOP, rawWord: 0, width: 1, aux: undefined, jumpTarget: undefined, uses: [], defs: [] };
    }
    if ((insn.opcode === Opcode.AND || insn.opcode === Opcode.OR) && insn.b === insn.c) {
      return { ...insn, opcode: Opcode.MOVE, rawWord: encodeAbc(Opcode.MOVE, insn.a, insn.b, 0) };
    }
    return insn;
  }));
  const dead = (facts === undefined ? new Set<number>() : deadResults(proto, rewritten, facts, joinedDivisions));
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
  const threadWithoutPoll = (start: number): number => {
    let pc = start;
    const seen = new Set<number>();
    while (!seen.has(pc) && seen.size < 64 && !pinned.has(pc)) {
      seen.add(pc);
      const index = indexOf.get(pc);
      if (index === undefined) break;
      const source = original[index]!, entry = rewritten[index]!;
      if (source.opcode === Opcode.JUMPX || source.opcode === Opcode.JUMPBACK) break;
      if (entry.opcode === Opcode.NOP) pc = original[index+1]?.pc ?? proto.code.length;
      else if (entry.opcode === Opcode.JUMP && entry.jumpTarget !== undefined) pc = entry.jumpTarget;
      else break;
    }
    return pc;
  };
  const equivalentEntries = (first: number, second: number, numericStep?: number, pureForks = false): boolean => {
    const pending = [[first, second] as const];
    const visited = new Set<string>();
    let budget = 64;
    let converges = false, endedSeparately = false, revisited = false;
    const commonTargets = new Set<number>();
    const mutableCaptures: number[][] = [];
    while (pending.length) {
      const [left, right] = pending.pop()!;
      const follow = pureForks ? threadWithoutPoll : thread;
      const lpc = follow(left), rpc = follow(right);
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
      // An exact method packet can be the first action on both entries.
      // NAMECALL and its fixed CALL are one unit; comparing the lookup
      // alone would risk separating receiver setup or skipping an effect.
      if (pureForks && l.opcode===Opcode.NAMECALL && r.opcode===Opcode.NAMECALL) {
        const a=rewritten[li+1], b=rewritten[ri+1];
        if (original[li]!.opcode!==Opcode.NAMECALL || original[ri]!.opcode!==Opcode.NAMECALL ||
            l.rawWord!==r.rawWord || l.aux!==r.aux || a?.opcode!==Opcode.CALL || b?.opcode!==Opcode.CALL ||
            original[li+1]?.opcode!==Opcode.CALL || original[ri+1]?.opcode!==Opcode.CALL ||
            a.pc!==l.pc+l.width || b.pc!==r.pc+r.width || a.a!==l.a || b.a!==r.a ||
            a.b<2 || a.c!==2 || a.rawWord!==b.rawWord) return false;
        explicitTargets ??= new Set([...original, ...rewritten].flatMap(insn=>
          insn.jumpTarget===undefined ? [] : [insn.jumpTarget]));
        if (explicitTargets.has(a.pc) || explicitTargets.has(b.pc)) return false;
        const x=original[li+2], y=original[ri+2];
        if (!x || !y || --budget<0) return false;
        pending.push([x.pc,y.pc]);
        continue;
      }
      if (pureForks && (l.opcode !== r.opcode || l.a !== r.a)) {
        const forkTargets = (i:DecodedInstruction, at:number) =>
          (i.opcode===Opcode.JUMPIF || i.opcode===Opcode.JUMPIFNOT) && original[at]!.opcode===i.opcode
            ? successors(i,original[at+1]?.pc).map(follow) : undefined;
        const lt=forkTargets(l,li), rt=forkTargets(r,ri);
        // When both are tests, only try peeling a side with an edge that
        // already lands on the other test, not arbitrary reorderings.
        const peelL=!!lt && (!rt || (lt.includes(rpc) && !rt.includes(lpc)));
        const peelR=!!rt && (!lt || (rt.includes(lpc) && !lt.includes(rpc)));
        if (peelL || peelR) {
          const destinations=(peelL ? lt : rt)!;
          if(destinations.length!==2 || destinations.includes(peelL?lpc:rpc)) return false;
          for(const dest of destinations) pending.push(peelL?[dest,rpc]:[lpc,dest]);
          continue;
        }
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
    if (pureForks && (revisited || endedSeparately)) return false;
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
      let at = indexOf.get(pc);
      if (at === undefined || shortWindowPcs.has(pc)) return undefined;
      const first = rewritten[at]!;
      const nilLoad = first.opcode === Opcode.LOADNIL ? first : undefined;
      if (nilLoad) at++;
      const insn = rewritten[at];
      if (insn === undefined || shortWindowPcs.has(insn.pc)) return undefined;
      if (nilLoad && (original[at - 1]?.opcode !== Opcode.LOADNIL ||
          (insn.opcode !== Opcode.JUMPIFEQ && insn.opcode !== Opcode.JUMPIFNOTEQ) ||
          (insn.a !== nilLoad.a && insn.aux !== nilLoad.a))) return undefined;
      if (!nilLoad && !(insn.opcode === Opcode.JUMPIF || insn.opcode === Opcode.JUMPIFNOT ||
          insn.opcode === Opcode.JUMPXEQKN || insn.opcode === Opcode.JUMPXEQKS ||
          insn.opcode === Opcode.JUMPXEQKB || insn.opcode === Opcode.JUMPXEQKNIL)) return undefined;
      if (insn.aux !== undefined) {
        // A literal test may occupy two instruction words. Compare its
        // original outgoing routes as well: an interruptible adapter is
        // not an ordinary branch even when it reaches the same endpoint.
        const routeWithoutPoll = (pc: number) => {
          const seen = new Set<number>();
          while (!seen.has(pc) && seen.size < 32) {
            seen.add(pc);
            const at = indexOf.get(pc);
            if (at === undefined) return false;
            const op = original[at]!;
            if (op.opcode === Opcode.JUMPX || op.opcode === Opcode.JUMPBACK) return false;
            if (op.opcode === Opcode.JUMP) pc = op.jumpTarget!;
            else if (op.opcode === Opcode.NOP) pc = original[at + 1]?.pc ?? proto.code.length;
            else return true;
          }
          return false;
        };
        if (!successors(original[at]!, original[at + 1]?.pc).every(routeWithoutPoll)) return undefined;
      }
      const targets = successors(insn, original[at + 1]?.pc).map(thread);
      if (targets.length !== 2) return undefined;
      return { targets, key: [nilLoad?.rawWord, insn.opcode, insn.a, insn.aux, ...targets].join(":") };
    };
    const redirectEntry = (pc: number, target: number) => {
      const index = indexOf.get(pc)!;
      rewritten[index] = { ...rewritten[index]!, opcode: Opcode.JUMP, rawWord: encodeAd(Opcode.JUMP, 0, 0),
        width: 1, aux: undefined, a: 0, jumpTarget: target, uses: [], defs: [] };
    };
    // Normalize a value chosen through the same unchanged, local Boolean
    // test twice. The early arm computes to a private scratch and copies
    // its result; the other arm computes the same operation straight into
    // the destination. Only the original ordinary transfers may be skipped.
    const refCells = new Set(original.flatMap(i=>i.opcode===Opcode.CAPTURE &&
      i.capture?.type===CaptureType.REF ? [i.capture.source] : []));
    const privateRegister = (r: number) => !refCells.has(r);
    const splitValueOpcodes = new Set([
      Opcode.LOADNIL,Opcode.LOADN,Opcode.LOADK,Opcode.LOADKX,Opcode.MOVE,Opcode.GETGLOBAL,
      Opcode.GETUPVAL,Opcode.GETIMPORT,Opcode.GETTABLE,Opcode.GETTABLEKS,Opcode.GETTABLEN,
      Opcode.ADD,Opcode.SUB,Opcode.MUL,Opcode.DIV,Opcode.MOD,Opcode.POW,Opcode.IDIV,
      Opcode.ADDK,Opcode.SUBK,Opcode.MULK,Opcode.DIVK,Opcode.MODK,Opcode.POWK,Opcode.IDIVK,
      Opcode.SUBRK,Opcode.DIVRK,Opcode.AND,Opcode.OR,Opcode.ANDK,Opcode.ORK,Opcode.NOT,Opcode.MINUS,Opcode.LENGTH,
    ]);
    const insnAt = (at:number) => {
      const i=indexOf.get(at);
      return i===undefined || shortWindowPcs.has(at) || pinned.has(at) ? undefined : rewritten[i];
    };
    const nextOf = (i:DecodedInstruction) => {
      const at=indexOf.get(i.pc);
      return at===undefined ? undefined : original[at+1]?.pc;
    };
    const after = (i:DecodedInstruction) => {
      const pc=nextOf(i);
      return pc===undefined ? undefined : threadWithoutPoll(pc);
    };
    const unchangedTest = (i:DecodedInstruction|undefined, register:number) =>
      i?.opcode===Opcode.JUMPIFNOT && i.a===register &&
      original[indexOf.get(i.pc)!]?.opcode===Opcode.JUMPIFNOT;
    const nextReadsNoScratch = (start:number, scratch:number, guard:number):boolean => {
      type Truth = 0|1|2; // unknown, falsy, truthy
      const pending:Array<[number, Truth]>=[[start,0]], seen=new Map<number,number>();
      while(pending.length) {
        const [pc, incoming]=pending.pop()!;
        const mask=seen.get(pc)??0;
        if(mask & (1 << incoming)) continue;
        if(!mask && seen.size>=256) return false;
        seen.set(pc,mask | (1 << incoming));
        const at=indexOf.get(pc);
        const i=at===undefined ? undefined : rewritten[at];
        if (!i) return false;
        if (i.uses.includes(scratch) ||
            (i.opcode===Opcode.RETURN && i.b===0 && i.a<=scratch) ||
            (i.call?.argumentCount==="multret" && i.a<scratch) ||
            (i.opcode===Opcode.SETLIST && i.c===0 && i.b<=scratch)) return false;
        const openResultBase = i.call?.resultCount === "multret" ? i.a :
          i.opcode===Opcode.GETVARARGS && i.b===0 ? i.a : undefined;
        // Stop only at a guaranteed write. Numeric/generic latch writes are
        // conditional, and an open pack may produce no values.
        if(i.defs.includes(scratch) && openResultBase===undefined &&
            (i.jumpTarget===undefined || i.opcode===Opcode.LOADB)) continue;
        const truth:Truth = i.defs.includes(guard) || (openResultBase!==undefined && openResultBase<=guard)
          ? 0 : incoming;
        // A future split may read its own scratch only on the route that
        // defined it. Exclude the contradictory second test if this
        // private VM slot has not been written between the branches.
        if(i.a===guard && i.jumpTarget!==undefined && (i.opcode===Opcode.JUMPIF || i.opcode===Opcode.JUMPIFNOT)) {
          const taken:Truth=i.opcode===Opcode.JUMPIF?2:1;
          const fall:Truth=taken===2?1:2, next=nextOf(i);
          if(truth===0 || truth===taken) pending.push([i.jumpTarget,taken]);
          if(next!==undefined && (truth===0 || truth===fall)) pending.push([next,fall]);
          continue;
        }
        // Model the encoded builtin shortcut as well as its fallback lane.
        // Its target CALL is the register contract of the fast call.
        if(isFastCall(i.opcode) && i.jumpTarget!==undefined) pending.push([i.jumpTarget,0]);
        for(const next of successors(i,nextOf(i))) pending.push([next,truth]);
      }
      return true;
    };
    for (let index=1; index<rewritten.length; index++) {
      const first=rewritten[index]!, snapshot=rewritten[index-1]!;
      if (snapshot.opcode!==Opcode.MOVE || snapshot.a===snapshot.b || snapshot.a>=proto.maxStackSize ||
          first.opcode!==Opcode.JUMPIFNOT || !unchangedTest(first,snapshot.a) ||
          shortWindowPcs.has(first.pc) || !privateRegister(snapshot.a)) continue;
      const earlyPc=after(first), rawFirst=original[index]!.jumpTarget;
      const early=earlyPc===undefined?undefined:insnAt(earlyPc);
      if (!early || rawFirst===undefined || !splitValueOpcodes.has(early.opcode) ||
          early.a===snapshot.a || early.uses.includes(early.a) || !privateRegister(early.a)) continue;
      const secondPc=after(early);
      const second=secondPc===undefined?undefined:insnAt(secondPc);
      if (!second || !unchangedTest(second,snapshot.a)) continue;
      const movePc=after(second), rawLate=original[indexOf.get(second.pc)!]!.jumpTarget;
      if (movePc===undefined || rawLate===undefined) continue;
      const move=insnAt(movePc), latePc=threadWithoutPoll(rawLate), late=insnAt(latePc);
      if (!move || !late || move.opcode!==Opcode.MOVE || move.b!==early.a ||
          (early.rawWord & ~0xff00)!==(late.rawWord & ~0xff00) || early.aux!==late.aux ||
          late.a!==move.a || late.a===snapshot.a || late.a===early.a) continue;
      let falsePc=threadWithoutPoll(rawFirst);
      const falseTest=insnAt(falsePc);
      if (falseTest && unchangedTest(falseTest,snapshot.a)) {
        const raw=original[indexOf.get(falseTest.pc)!]!.jumpTarget;
        if(raw!==undefined) falsePc=threadWithoutPoll(raw);
      }
      if(falsePc!==latePc) continue;
      const earlyTail=after(move), lateTail=after(late);
      if(earlyTail===undefined || lateTail===undefined ||
         (earlyTail!==lateTail && !equivalentEntries(earlyTail,lateTail,undefined,true)) ||
         !nextReadsNoScratch(lateTail,early.a,snapshot.a)) continue;
      redirectEntry(first.pc,latePc);
    }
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
          const firstPc = indexOf.get(prep.entry);
          const first = firstPc === undefined ? undefined : rewritten[firstPc];
          const fall = firstPc === undefined ? undefined : original[firstPc + 1]?.pc;
          if (first && fall !== undefined && !shortWindowPcs.has(first.pc) &&
              (first.opcode === Opcode.JUMPIF || first.opcode === Opcode.JUMPIFNOT) &&
              first.jumpTarget === target && threadWithoutPoll(fall) === thread(fall) &&
              thread(fall) !== target && equivalentEntries(fall, target, undefined, true)) {
            // The prep selects between two proven copies of one body. Leave
            // every other incoming edge alone, and retain the numeric latch.
            redirectEntry(first.pc, thread(fall));
            rewritten[index] = { ...insn, jumpTarget: thread(fall) };
          } else {
            if (!equivalentEntries(prep.entry, target, insn.pc)) continue;
            rewritten[index] = { ...insn, jumpTarget: prep.entry };
          }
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
    // A first-trip selector can enter a copied prefix on one arm and the
    // actual polled loop header on the other. Keep the witnessed JUMPBACK
    // untouched. Only discard the selector when both full prefixes have
    // the same ordered effects and rejoin the same real continuations.
    if (!proto.feedback.length && heads.size) for (const [at, selector] of rewritten.entries()) {
      if (selector.opcode !== Opcode.JUMPIF && selector.opcode !== Opcode.JUMPIFNOT) continue;
      const raw = original[at]!, next = original[at + 1]?.pc;
      if (raw.opcode !== selector.opcode || raw.a !== selector.a || next === undefined ||
          raw.jumpTarget === undefined || pinned.has(selector.pc) || shortWindowPcs.has(selector.pc)) continue;
      const fall = threadWithoutPoll(next), taken = threadWithoutPoll(raw.jumpTarget);
      if (fall === taken || fall !== thread(next) || taken !== selector.jumpTarget || heads.has(fall) === heads.has(taken)) continue;
      if (equivalentEntries(fall, taken, undefined, true)) redirectEntry(selector.pc, heads.has(fall) ? fall : taken);
    }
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
        const fixedCallHead = (start:number): boolean => {
          let at = start;
          const setup = new Set([Opcode.MOVE,Opcode.LOADNIL,Opcode.LOADN,Opcode.LOADK,
            Opcode.LOADKX,Opcode.GETGLOBAL,Opcode.GETIMPORT,Opcode.GETTABLEKS]);
          for(let n=0;n<7;n++) {
            const i=indexOf.get(at);
            if(i===undefined || shortWindowPcs.has(at) || pinned.has(at)) return false;
            const insn=rewritten[i]!, next=original[i+1]?.pc;
            if(next===undefined || insn.jumpTarget!==undefined) return false;
            if(insn.opcode===Opcode.CALL) {
              const t=indexOf.get(threadWithoutPoll(next));
              const test=t===undefined?undefined:rewritten[t];
              return insn.b>0 && insn.c===2 &&
                (test?.opcode===Opcode.JUMPIF || test?.opcode===Opcode.JUMPIFNOT);
            }
            if(!setup.has(insn.opcode)) return false;
            at=threadWithoutPoll(next);
          }
          return false;
        };
        const hasCallGuard = fixedCallHead(head);
        let testPc = head;
        let hasTest = false;
        for (let step = 0; step < 6; step++) {
          const at = indexOf.get(testPc);
          if (at === undefined || shortWindowPcs.has(testPc)) break;
          const entry = rewritten[at]!;
          if (entry.jumpTarget !== undefined && !unconditional(entry) && !isFastCall(entry.opcode) &&
              entry.opcode !== Opcode.FORNLOOP && entry.opcode !== Opcode.FORNPREP &&
              entry.opcode !== Opcode.FORGLOOP && entry.opcode !== Opcode.FINCONSTRUCT) { hasTest = true; break; }
          // A global read can invoke an environment metamethod, so do not
          // classify it as inert. Permit a single leading global read only
          // when the entire copied guard is later proved to perform that
          // exact read with identical operands and ordered continuations.
          const leadingGlobal = step===0 && entry.opcode===Opcode.GETGLOBAL;
          if ((!prefix.has(entry.opcode) && !leadingGlobal) ||
              entry.jumpTarget !== undefined || original[at + 1] === undefined) break;
          testPc = thread(original[at + 1]!.pc);
        }
        if (!hasTest && !hasCallGuard) continue;
        const entries = candidates.get(opcodeKey(h));
        if (!entries || entries.length > 24) continue;
        for (const c of entries) {
          const candidate = rewritten[c]!;
          if (hasCallGuard && !fixedCallHead(candidate.pc)) continue;
          if (!equivalentEntries(head,candidate.pc,undefined,hasCallGuard)) continue;
          redirectEntry(candidate.pc,head);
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
      // A side-effect-free entry selector may choose an extra peeled copy.
      // Both copy heads and a real cyclic restart must agree on every
      // execution path. Share the witnessed cyclic head, not a copied test.
      if (proto.instructions.some(i => i.opcode === Opcode.ADDK && i.a === i.b)) {
        for (const [selectorIndex, selector] of rewritten.entries()) {
          if (selector.opcode !== Opcode.JUMPIF && selector.opcode !== Opcode.JUMPIFNOT) continue;
          if (original[selectorIndex]!.opcode !== selector.opcode || shortWindowPcs.has(selector.pc)) continue;
          const nextPc = original[selectorIndex+1]?.pc;
          const rawTaken = original[selectorIndex]!.jumpTarget;
          if (nextPc === undefined || rawTaken === undefined) continue;
          const fall = threadWithoutPoll(nextPc), taken = threadWithoutPoll(rawTaken);
          if (fall === taken || taken !== selector.jumpTarget || !repeatPrefix(fall) || !repeatPrefix(taken)) continue;
          const first = rewritten[indexOf.get(fall)!]!, second = rewritten[indexOf.get(taken)!]!;
          if (first.opcode !== Opcode.ADDK || first.a !== first.b ||
              first.rawWord !== second.rawWord || !equivalentEntries(fall,taken,undefined,true)) continue;
          const same = candidates.get(opcodeKey(first));
          if (!same || same.length > 12) continue;
          graph ??= collectEdges();
          const cfg = graph;
          const canonical = same.map(i=>rewritten[i]!.pc).filter(pc => {
            if (pc === fall || pc === taken || !repeatPrefix(pc)) return false;
            const forward = visit(pc,cfg.forward), reverse = visit(pc,cfg.reverse);
            const cycle = forward && reverse && [...forward].filter(at=>reverse.has(at));
            return !!cycle && cycle.length > 1 && !cycle.includes(fall) && !cycle.includes(taken) &&
              reverse.has(selector.pc) &&
              equivalentEntries(fall,pc,undefined,true) && equivalentEntries(taken,pc,undefined,true);
          });
          if (canonical.length !== 1) continue;
          redirectEntry(selector.pc,canonical[0]!);
          // Retry on the rewritten layout in the next normalization pass.
          graph = undefined;
          break;
        }
      }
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
      if (terminal?.opcode !== Opcode.RETURN || terminal.b !== 0 || terminal.a > producer.a) continue;
      // Lower slots are fixed prefix values. The return still reads them
      // after the same producer has set the top; never admit a return
      // starting inside the producer's dynamic (possibly empty) pack.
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
  return rebuildNormalizedPrototype(proto, kept, thread);
}

/** In a proven linear packet there are no encoded PC edges to relocate.
 * Keep the same instruction decoder and monotonic debug-boundary rules,
 * but avoid a PC Map and temporary boxed word/line arrays. */
function rebuildLinearPrototype(proto: Prototype, kept: DecodedInstruction[]): Prototype {
  if (!kept.length) return proto;
  const offsets = new Uint32Array(kept.length + 1);
  let size = 0;
  for (let i = 0; i < kept.length; i++) {
    offsets[i] = size;
    size += kept[i]!.width;
  }
  offsets[kept.length] = size;
  const code = new Uint32Array(size);
  for (let i = 0; i < kept.length; i++) {
    const insn = kept[i]!, pc = offsets[i]!;
    code[pc] = insn.rawWord;
    if (insn.width === 2) code[pc + 1] = insn.aux!;
  }
  if (size === proto.code.length && code.every((word, pc) => word === proto.code[pc])) return proto;
  const instructions = decodeCodeStream(code, proto.constants.length);
  for (let i = 0; i < instructions.length; i++) {
    const origin = kept[i]!;
    instructions[i]!.originalPc = origin.originalPc ?? origin.pc;
  }
  const boundary = (pc: number): number => {
    let low = 0, high = kept.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (kept[mid]!.pc < pc) low = mid + 1;
      else high = mid;
    }
    return offsets[low]!;
  };
  let lineInfo: LineInfo | undefined;
  if (proto.lineInfo) {
    const absolute = new Int32Array(size);
    let previous = 0;
    for (let i = 0; i < kept.length; i++) {
      const insn = kept[i]!, target = offsets[i]!;
      for (let word = 0; word < insn.width; word++) {
        const line = lineAt(proto, insn.pc + word) ?? proto.lineDefined;
        absolute[target + word] = line - previous;
        previous = line;
      }
    }
    lineInfo = { lineGapLog2: 0, deltas: new Uint8Array(size), absolute };
  }
  return { ...proto, code, instructions, lineInfo,
    locals: proto.locals.map(local => ({ ...local, startPc: boundary(local.startPc), endPc: boundary(local.endPc) })),
    feedback: proto.feedback.map(item => ({ ...item, pc: boundary(item.pc) })),
  };
}

function rebuildNormalizedPrototype(proto: Prototype, kept: DecodedInstruction[],
  thread: (pc: number) => number): Prototype {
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
