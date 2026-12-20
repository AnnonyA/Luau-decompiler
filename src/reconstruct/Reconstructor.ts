import { lowerOverlappingDag } from "./AcyclicDispatch.js";
import { RewindableMembership } from "./RewindableMembership.js";
import { normalizationSource } from "../decode/NormalizeControlFlow.js";
import { findCyclicBlocks } from "../cfg/Cycles.js";
import type {
  BinaryOperator,
  Block,
  Expression,
  IfExpressionBranch,
  Statement,
  TableField,
} from "../ast/Ast.js";
import { block, ident, lit } from "../ast/Ast.js";
import { foldTemporaries } from "../ast/TempFolding.js";
import { analyzeBindings, canIntroduceImplicitSelf, renameFreeBindings } from "../analysis/Bindings.js";
import { effectOf } from "../analysis/SideEffects.js";
import { indexRegisterUses } from "./RegisterUseIndex.js";
import { FieldKeyIndex, expressionsEqual, literalFieldName, sameFieldKey } from "./FieldKeyIndex.js";
import { buildControlFlowGraph, type BasicBlock, type ControlFlowGraph } from "../cfg/ControlFlowGraph.js";
import { computeDominators, computePostDominators, type DominatorTree, type PostDominatorTree } from "../cfg/Dominators.js";
import { findNaturalLoops, followPureJumps, type NaturalLoop } from "../cfg/NaturalLoops.js";
import { structureControlFlow, type StructureInfo } from "../cfg/Structure.js";
import type { LuauConstant } from "../decode/Constant.js";
import type { DecodedInstruction } from "../decode/DecodedInstruction.js";
import { BuiltinFunction, CaptureType, Opcode, isFastCall } from "../decode/Opcode.js";
import {lineAt, type BytecodeModule, type Prototype} from "../decode/Prototype.js";
import type { Diagnostic } from "../diagnostics.js";
import { buildSsa, buildSsaForSource, ssaDefAt, ssaUseAt, type SsaFunction } from "../ssa/SsaBuilder.js";
import { openTailsAt } from "../dataflow/OpenTails.js";
import { computeLiveness, type Liveness } from "../dataflow/Liveness.js";
import { NameAllocator, debugNameAt, isValidIdentifier, parameterNames, variadicEntryLabel } from "./Naming.js";
import { nativeGenericIterationNames, nativeNumericInductionName } from "./NumericInductionDebug.js";
import { coincidentTableIteratorFactory, tableIteratorImport } from "./NativeTableIteratorProtocol.js";
import { repeatedArithmeticRegion } from "./RepeatedArithmetic.js";
import { sharedPrototypeFamily } from "./SharedPrototypeFamily.js";
import { namedClosureDeclaration } from "./ClosureNames.js";
import { eventCallbackName, nameFromMethod, nameFromProperty } from "./RobloxSemantics.js";
import { ClosureEffects } from "./ClosureEffects.js";
import { analyzeClosureCachePriming, closureCacheKey, type CaptureIdentity } from "./ClosureCachePriming.js";
import { groupDebugDeclarations, parallelLocalDefinitions } from "./DebugDeclarations.js";
import { sharedGuardShape, sharedGuardRegion, twoSidedGuardRegion } from "./SharedGuards.js";
import { nativeUpvalueTypes } from "./NativeFormalTypes.js";
import { provesPrivateOpenListSuffix } from "./PrivateOpenListSuffix.js";
import { restoreTemplateFieldOrder } from "./TemplateFieldOrder.js";

export interface FunctionIr {
  cfg: ControlFlowGraph;
  dominators: DominatorTree;
  postDominators: PostDominatorTree;
  ssa: SsaFunction;
  loops: NaturalLoop[];
  structure: StructureInfo;
}

export function analyzePrototype(prototype: Prototype): FunctionIr {
  return analyzePrototypeInner(prototype, false);
}

function analyzePrototypeInner(prototype: Prototype, sourceOnly: boolean): FunctionIr {
  const cfg = buildControlFlowGraph(prototype);
  const dominators = computeDominators(cfg);
  const postDominators = computePostDominators(cfg);
  const ssa = sourceOnly ? buildSsaForSource(cfg, dominators) : buildSsa(cfg, dominators);
  const loops = findNaturalLoops(cfg, dominators);
  const structure = structureControlFlow(cfg, dominators, postDominators, loops);
  return { cfg, dominators, postDominators, ssa, loops, structure };
}

interface IterationTopology {
  members: ReadonlyMap<NaturalLoop, ReadonlySet<number>>;
  owners: ReadonlyMap<number, readonly ReadonlySet<number>[]>;
  backEdges: ReadonlyMap<number, ReadonlySet<number>>;
  headers: ReadonlySet<number>;
}

const iterationTopologies = new WeakMap<FunctionIr, IterationTopology>();

function iterationTopology(ir: FunctionIr): IterationTopology {
  const prior = iterationTopologies.get(ir);
  if (prior) return prior;
  const members = new Map<NaturalLoop, ReadonlySet<number>>();
  const owners = new Map<number, ReadonlySet<number>[]>();
  const backEdges = new Map<number, Set<number>>();
  const headers = new Set<number>();
  for (const loop of ir.loops) {
    const inside = new Set(loop.blocks);
    members.set(loop, inside);
    headers.add(loop.header);
    for (const id of inside) {
      const existing = owners.get(id);
      if (existing) existing.push(inside);
      else owners.set(id, [inside]);
    }
    for (const { from, to } of loop.backEdges) {
      const existing = backEdges.get(from);
      if (existing) existing.add(to);
      else backEdges.set(from, new Set([to]));
    }
  }
  const topology = { members, owners, backEdges, headers };
  iterationTopologies.set(ir, topology);
  return topology;
}

/** Global reachability from an outer boundary can return along a cycle.
 * Keep a join both arms must enter first, without entering a new loop,
 * crossing the boundary, or starting another iteration. */
function detachedArmChangesOwnership(insn: DecodedInstruction): boolean {
  return insn.capture !== undefined || insn.opcode === Opcode.CLOSEUPVALS ||
    insn.opcode === Opcode.NEWCLOSURE || insn.opcode === Opcode.DUPCLOSURE ||
    insn.opcode === Opcode.JUMPBACK || insn.opcode === Opcode.BREAK ||
    insn.opcode === Opcode.GETVARARGS || insn.call?.argumentCount === "multret" ||
    insn.call?.resultCount === "multret";
}

export function keepsEarlierLocalJoin(
  ir: FunctionIr, split: BasicBlock, loop: NaturalLoop | undefined, join: number, stop: number,
  visited: ReadonlySet<number>, emitted: ReadonlySet<number>, isRoutedBoundary?: (id: number) => boolean,
  canRejoinInside = false,
): boolean {
  if (join === stop || join === split.id || join === loop?.header || emitted.has(join) || visited.has(join) ||
      !ir.postDominators.postDominates(join, split.id) ||
      !ir.dominators.dominates(split.id, join)) return false;
  const topology = iterationTopology(ir);
  const inside = loop && topology.members.get(loop);
  if (topology.headers.has(join)) return false;
  // An exit suffix may still be emitted under the active loop, even though
  // none of its blocks can reach the loop latch. Keep a private linear
  // diamond in that suffix, but never use this to cross an iteration or
  // to replace an exit target with a plain branch join.
  // Another guard in the exit suffix may set an outer stop that is itself
  // detached. The path proof below still rejects every edge reaching it
  // before the local join, as well as every loop boundary or transfer.
  const detached = isRoutedBoundary !== undefined && inside !== undefined &&
    !inside.has(split.id) && !inside.has(join);
  if (loop && (!inside || (!detached && (!inside.has(split.id) || !inside.has(join))))) return false;
  // An inner boundary is not necessarily an iteration transfer. Permit
  // only local prefixes that neither change ownership nor touch the latch.
  const innerStop = !detached && inside?.has(stop);
  if (innerStop && (!canRejoinInside || join === loop?.latch || split.instructions.some(detachedArmChangesOwnership))) return false;
  const splitOwners = detached ? topology.owners.get(split.id) ?? [] : [];
  const staysDetached = (id: number): boolean => {
    const owners = topology.owners.get(id) ?? [];
    return owners.length === splitOwners.length && splitOwners.every(owner => owner.has(id)) &&
      !isRoutedBoundary!(id);
  };
  if (detached && (!staysDetached(split.id) || !staysDetached(join) ||
      followPureJumps(ir.cfg, join) !== join ||
      split.instructions.some(detachedArmChangesOwnership))) return false;
  // With no active loop, do not steal a region that belongs to one.
  if (!loop && (topology.owners.has(split.id) || topology.owners.has(join))) return false;
  // Use a bounded all-path proof, not mere reachability. An edge around
  // the join, a return, or a nested iteration leaves the old boundary.
  const state = new Map<number, 1 | 2>();
  const prove = (id: number): boolean => {
    if (id === join) return true;
    if (id === stop || (detached ? !staysDetached(id) : inside ? !inside.has(id) : topology.owners.has(id)) ||
        id === split.id || id === loop?.latch ||
        emitted.has(id) || visited.has(id) || topology.headers.has(id)) return false;
    const checked = state.get(id);
    if (checked !== undefined) return checked === 2;
    if (state.size >= 32) return false;
    const block = ir.cfg.blocks[id];
    if (!block || block.unreachable || block.successors.length === 0 ||
        (innerStop && block.instructions.some(detachedArmChangesOwnership)) ||
        (detached && (block.successors.length !== 1 || !ir.dominators.dominates(split.id, id) ||
          block.instructions.some(detachedArmChangesOwnership)))) return false;
    state.set(id, 1);
    if (!block.successors.every(prove)) return false;
    state.set(id, 2);
    return true;
  };
  return split.successors.every(prove);
}

/** A global post-dominator may be reached only in a later iteration. Replace
 * that boundary only when a bounded acyclic prefix proves a shared point in
 * this iteration, with RETURN as its sole permitted alternative terminator.
 * The new point has no phis and the prefixes cannot change its live inputs. */
export function findIterationContinuation(
  ir: FunctionIr, basic: BasicBlock, loop: NaturalLoop, selected: number,
  liveness: Liveness, emitted: ReadonlySet<number> = new Set(),
): number | undefined {
  if (basic.fallthrough === undefined || basic.branch === undefined) return undefined;
  const topology = iterationTopology(ir);
  const inside = topology.members.get(loop) ?? new Set(loop.blocks);
  if (!inside.has(selected)) return undefined;
  // This is just the membership test for the union of regions not owning
  // the split. The live inputs and changing emitted set remain per query.
  const otherLoopOwns = (id: number) => topology.owners.get(id)?.some(owner => !owner.has(basic.id)) ?? false;
  const backward = (from: number, to: number) =>
    topology.backEdges.get(from)?.has(to) || ir.dominators.dominates(to, from);
  const prefix = (start: number, join: number, bounded: boolean): boolean => {
    const states = new Map<number, 1 | 2>();
    const pending: Array<[number, boolean]> = [[start, false]];
    const live = liveness.liveIn[join] ?? new Set<number>();
    let reachesJoin = false;
    while (pending.length) {
      const [id, complete] = pending.pop()!;
      if (id === join) { reachesJoin = true; continue; }
      if (id === basic.id || id === loop.header) return false;
      if (complete) { states.set(id, 2); continue; }
      if (states.get(id) === 1) return false;
      if (states.get(id) === 2) continue;
      const block = ir.cfg.blocks[id];
      if (!block || block.unreachable || states.size >= 512) return false;
      const returns = block.successors.length === 0 && block.instructions.at(-1)?.opcode === Opcode.RETURN;
      if (!inside.has(id) && !returns) return false;
      if (bounded && (otherLoopOwns(id) || emitted.has(id) || block.instructions.some(insn =>
        insn.defs.some(register => live.has(register)) || iterationPrefixChangesOwnership(insn)))) return false;
      states.set(id, 1);
      if (returns) { states.set(id, 2); continue; }
      if (!block.successors.length) return false;
      pending.push([id, true]);
      for (const successor of block.successors) {
        if (backward(id, successor)) return false;
        pending.push([successor, false]);
      }
    }
    return reachesJoin;
  };
  // Keep every existing boundary whose paths already stay in this iteration.
  if (prefix(basic.fallthrough, selected, false) && prefix(basic.branch, selected, false)) return undefined;
  const distances = (start: number): Map<number, number> | undefined => {
    const result = new Map<number, number>();
    const pending: Array<[number, number]> = [[start, 0]];
    for (let index = 0; index < pending.length; index++) {
      const [id, distance] = pending[index]!;
      if (result.has(id) || id === basic.id || id === loop.header || !inside.has(id)) continue;
      if (result.size >= 512) return undefined;
      result.set(id, distance);
      for (const successor of ir.cfg.blocks[id]?.successors ?? []) {
        if (!backward(id, successor)) pending.push([successor, distance + 1]);
      }
    }
    return result;
  };
  const thenDistances = distances(basic.fallthrough), elseDistances = distances(basic.branch);
  if (!thenDistances || !elseDistances) return undefined;
  const candidates = [...thenDistances.keys()].filter(id => id !== selected && elseDistances.has(id) &&
    !emitted.has(id) && !otherLoopOwns(id) && ir.dominators.dominates(basic.id, id) &&
    !topology.headers.has(id) && !(ir.ssa.phis.get(id)?.length));
  candidates.sort((a, b) => Math.max(thenDistances.get(a)!, elseDistances.get(a)!) -
    Math.max(thenDistances.get(b)!, elseDistances.get(b)!) ||
    thenDistances.get(a)! + elseDistances.get(a)! - thenDistances.get(b)! - elseDistances.get(b)!);
  for (const join of candidates.slice(0, 32)) {
    if (prefix(basic.fallthrough, join, true) && prefix(basic.branch, join, true)) return join;
  }
  return undefined;
}

function iterationPrefixChangesOwnership(insn: DecodedInstruction): boolean {
  const opcode = insn.opcode;
  return effectOf(insn) === "unknown" || opcode === Opcode.PREPVARARGS || opcode === Opcode.BREAK ||
    opcode === Opcode.CAPTURE || opcode === Opcode.CLOSEUPVALS || opcode === Opcode.NEWCLOSURE ||
    opcode === Opcode.DUPCLOSURE || opcode === Opcode.SETUPVAL || opcode === Opcode.CALL ||
    opcode === Opcode.CALLFB || opcode === Opcode.GETVARARGS || isFastCall(opcode) ||
    opcode === Opcode.NAMECALL || opcode === Opcode.NAMECALLUDATA ||
    opcode === Opcode.NEWTABLE || opcode === Opcode.DUPTABLE ||
    opcode === Opcode.SETTABLE || opcode === Opcode.SETTABLEKS || opcode === Opcode.SETTABLEN ||
    opcode === Opcode.SETLIST || opcode === Opcode.SETGLOBAL || opcode === Opcode.SETUDATAKS ||
    opcode === Opcode.FORNPREP || opcode === Opcode.FORNLOOP || opcode === Opcode.FORGLOOP ||
    opcode === Opcode.FORGPREP || opcode === Opcode.FORGPREP_INEXT || opcode === Opcode.FORGPREP_NEXT;
}

export interface ReconstructedFunction {
  name?: string;
  params: string[];
  isVararg: boolean;
  body: Block;
  ir: FunctionIr;
  /** Generated names of bindings whose register use proves a declared local. */
  declaredLocals: ReadonlySet<string>;
  /** The same evidence kept in its producing function's namespace. */
  declaredLocalsByPrototype: ReadonlyMap<number, ReadonlySet<string>>;
  /** Allocator-suffixed working name -> the name that was asked for. */
  nameStems: ReadonlyMap<string, string>;
  /** Every binding name this reconstruction chose itself. */
  workingNames: ReadonlySet<string>;
  /** Identity proof limits are observable to API callers, not hidden in source. */
  closureIdentityDiagnostics: readonly Diagnostic[];
  guardedNumericBodies: readonly Block[];
}

export interface CaptureBinding {
  /** The local name the child should use for this upvalue. */
  name?: string;
  /** Expression to inline for immutable (VAL) captures. */
  expression?: Expression;
  /** REF capture: the child may assign to the upvalue. */
  mutable: boolean;
  /** Known value-captured function; REF cells never receive this proof. */
  prototypeId?: number;
}

export interface ChildContext {
  allocator: NameAllocator;
  captures: Map<number, CaptureBinding>;
}

export function reconstructFunction(
  module: BytecodeModule,
  proto: Prototype,
  parentContext?: ChildContext,
  guardedNumericIds?: ReadonlySet<number>,
): ReconstructedFunction {
  return reconstruct(module, proto, parentContext, guardedNumericIds, false);
}

/** Source-only entry point. Keep the inspection SSA on reconstructFunction. */
export function reconstructSourceFunction(
  module: BytecodeModule, proto: Prototype, guardedNumericIds?: ReadonlySet<number>,
): Omit<ReconstructedFunction, "ir"> {
  // The later AST passes do not need to keep the analysis graph alive.
  const {ir: _inspection, ...source} = reconstruct(module, proto, undefined, guardedNumericIds, true);
  return source;
}

function reconstruct(
  module: BytecodeModule, proto: Prototype, parentContext: ChildContext | undefined,
  guardedNumericIds: ReadonlySet<number> | undefined, sourceOnly: boolean,
): ReconstructedFunction {
  const allocator = parentContext ? new NameAllocator(parentContext.allocator) : moduleNameAllocator(module);
  const seen = new Set<number>(), reusable = new Set<number>();
  for (const owner of module.prototypes) for (const instruction of owner.instructions) {
    const id = instruction.opcode===Opcode.NEWCLOSURE ? owner.childProtoIds[instruction.d] : undefined;
    if (id===undefined) continue;
    if (seen.has(id)) reusable.add(id);
    else seen.add(id);
  }
  const names = new ReconstructionNames(analyzeClosureCachePriming(module), reusable, guardedNumericIds, sourceOnly);
  const result = buildFunction(module, proto, allocator, parentContext?.captures ?? new Map(), names);
  names.finish();
  return result;
}

/** Cleanup still consumes chunk-wide spelling hints. Keep a suffix hint only
 * when every function that produced that spelling agrees on its origin. */
export class ReconstructionNames {
  constructor(readonly closureCachePrimes: ReadonlyMap<string, readonly CaptureIdentity[]>,
    readonly reusableCaptureProtos: ReadonlySet<number>,
    readonly guardedNumericIds?: ReadonlySet<number>, readonly sourceOnly = false) {}
  readonly closureIdentityDiagnostics: Diagnostic[] = [];
  private readonly identityNotes = new Set<string>();
  identityDiagnostic(code: string, prototypeId: number, pc: number, message: string): void {
    const key = `${code}:${prototypeId}:${pc}`;
    if (this.identityNotes.has(key)) return;
    this.identityNotes.add(key);
    this.closureIdentityDiagnostics.push({severity: "warning", code, prototypeId, pc, message});
  }
  readonly declaredLocals = new Set<string>();
  readonly declaredLocalsByPrototype = new Map<number, Set<string>>();
  readonly nameStems = new Map<string, string>();
  readonly workingNames = new Set<string>();

  // A speculative guard may reconstruct a child and then discard its entire
  // path. Merge only the functions that survive the final parent rollback.
  readonly functions: Array<{prototypeId: number; allocator: NameAllocator; guardedBody?: Block}> = [];
  readonly guardedNumericBodies: Block[] = [];

  finish(): void {
    for (const {prototypeId, allocator, guardedBody} of this.functions) {
      this.record(prototypeId, allocator);
      if (guardedBody) this.guardedNumericBodies.push(guardedBody);
    }
  }

  private record(prototypeId: number, allocator: NameAllocator): void {
    const localNames = this.declaredLocalsByPrototype.get(prototypeId) ?? new Set<string>();
    for (const name of allocator.declaredLocals) localNames.add(name);
    this.declaredLocalsByPrototype.set(prototypeId, localNames);
    for (const name of allocator.declaredLocals) this.declaredLocals.add(name);
    for (const name of allocator.allocated) {
      const stem = allocator.stems.get(name);
      if (!this.workingNames.has(name)) {
        this.workingNames.add(name);
        if (stem) this.nameStems.set(name, stem);
      } else if (this.nameStems.get(name) !== stem) {
        this.nameStems.delete(name);
      }
    }
  }
}

function buildFunction(
  module: BytecodeModule, proto: Prototype, allocator: NameAllocator,
  captures: Map<number, CaptureBinding>, names: ReconstructionNames, family?: PrototypeFactories,
): ReconstructedFunction {
  if (family) allocator.protectCapture(family.table);
  const expressions: Expression[] = [];
  for (let index = 0; index < proto.numUpvalues; index++) {
    const capture = captures.get(index);
    if (capture?.name) allocator.protectCapture(capture.name);
    if (capture?.expression) expressions.push(capture.expression);
    if (!capture?.name && !capture?.expression) allocator.protectCapture(proto.upvalueNames[index] ?? `up${index}`);
  }
  if (expressions.length) {
    const free = analyzeBindings(block([{kind: "return", values: expressions}])).globals;
    for (const name of free) allocator.protectCapture(name);
  }
  const ir = analyzePrototypeInner(proto, names.sourceOnly);
  const builder = new SourceBuilder(module, proto, ir, allocator, captures, names, family);
  const reconstructedBody = block(builder.build());
  const body = proto.locals.length ? groupDebugDeclarations(reconstructedBody) : reconstructedBody;
  names.functions.push({prototypeId: proto.id, allocator, guardedBody: names.guardedNumericIds?.has(proto.id) ? body : undefined});
  return {
    name: proto.debugName,
    params: builder.params,
    isVararg: proto.isVararg,
    body,
    ir,
    declaredLocals: names.declaredLocals,
    declaredLocalsByPrototype: names.declaredLocalsByPrototype,
    nameStems: names.nameStems,
    workingNames: names.workingNames,
    closureIdentityDiagnostics: names.closureIdentityDiagnostics,
    guardedNumericBodies: names.guardedNumericBodies,
  };
}

/** Collect the immutable global and prototype-name inventory once per reconstruction. */
function moduleNameAllocator(module: BytecodeModule): NameAllocator {
  const globals = new Set<string>();
  const functionNames = new Set<string>();
  for (const prototype of module.prototypes) {
    if (prototype.debugName && isValidIdentifier(prototype.debugName)) functionNames.add(prototype.debugName);
    for (const insn of prototype.instructions) {
      if (insn.opcode === Opcode.GETGLOBAL || insn.opcode === Opcode.SETGLOBAL) {
        const constant = prototype.constants[insn.aux ?? 0];
        if (constant?.kind === "string") globals.add(constant.value);
      } else if (insn.opcode === Opcode.GETIMPORT) {
        const iteratorImport = tableIteratorImport(prototype, insn);
        if (iteratorImport) globals.add(iteratorImport.dynamic);
      }
    }
    for (const constant of prototype.constants) {
      if (constant.kind === "import" && constant.path[0]) globals.add(constant.path[0]);
      // Native vector literals are reconstructed as calls even when the
      // namespace is absent from the original module's global inventory.
      if (constant.kind === "vector") globals.add("vector");
    }
  }
  return new NameAllocator(globals, functionNames, new NameAllocator());
}

type NumericInputs = { prep: DecodedInstruction | undefined; start: Expression; stop: Expression; step: Expression };
type GenericInputs = { prep: DecodedInstruction | undefined; step: DecodedInstruction | undefined; iterators: Expression[] };

interface Binding {
  name?: string;
  expression: Expression;
  pinned: boolean;
  /** An identifier borrowed from another register/global is readable, not an
   * assignment target when this register is reused for a different value. */
  alias?: boolean;
  methodSelf?: number;
  /** The binding was created from a literal nil (LOADNIL). */
  nilLiteral?: boolean;
  /** A forward closure binding or live REF cell; writes must reuse its name
   * until CLOSEUPVALS ends the cell's register lifetime. */
  forwardRef?: boolean;
}

interface PendingTable {
  register: number;
  fields: TableField[];
  // Keep delayed children at their original store positions relative to
  // already-collected scalar/list fields.
  nested: Array<{ before: number; field: { name?: string; key?: Expression }; child: PendingTable }>;
  startPc: number;
  role: string;
  flushed: boolean;
  name?: string;
  /** A collapsed store cannot be replayed as an exact hash insertion sequence. */
  elidedStore?: true;
  /** Exact key-only one-slot DUPTABLE allocation, before any field store. */
  templateKey?: string;
}

/** Mutable state of a pending table, for dry-run rollback. */
interface PendingSnapshot {
  pending: PendingTable;
  fields: TableField[];
  nested: PendingTable["nested"];
  flushed: boolean;
  name?: string;
  elidedStore?: true;
}

interface ValuePath {
  guards: Expression[];
  value?: Expression;
}

type DefinitionUse = Readonly<{count: number; outsideBlock: boolean}>;

// The common summaries are immutable; only the distinct CFG queries belong
// in the cache. Do not clamp the exact count of an unindexed query.
const definitionSummaries: readonly DefinitionUse[] = [0, 1, 2].flatMap(count =>
  [false, true].map(outsideBlock => Object.freeze({count, outsideBlock})));

function definitionSummary(count: number, outsideBlock: boolean): DefinitionUse {
  return definitionSummaries[count * 2 + Number(outsideBlock)] ?? {count, outsideBlock};
}

interface BlockRegisterUse {
  count: number;
  firstWrite: number;
}

interface PrototypeFactories {
  table: string;
  members: ReadonlySet<number>;
}

/** @internal Not exported from the package entry point. */
export class SourceBuilder {
  private readonly localFactories = new Map<string, PrototypeFactories>();
  readonly params: string[] = [];
  private readonly env = new Map<number, Binding>();
  private readonly refCells = new Set<string>();
  private lastReferenceByValue?: Map<number, number>;

  /** REF can be opened by a sibling created after a VAL closure. Use the
   * exact SSA version, not merely a register reused later for another local. */
  private valueGetsLaterRef(capture: DecodedInstruction, source: number): boolean {
    const id = this.closureEffects.valueAt(capture, source);
    if (id === undefined) return false;
    if (!this.lastReferenceByValue) {
      this.lastReferenceByValue = new Map();
      for (const op of this.proto.instructions) {
        if (op.capture?.type !== CaptureType.REF) continue;
        const value = this.closureEffects.valueAt(op, op.capture.source);
        if (value !== undefined) this.lastReferenceByValue.set(value, op.pc);
      }
    }
    return (this.lastReferenceByValue.get(id) ?? -1) > capture.pc;
  }
  private readonly scalarRewritesByBlock = new Map<number, Map<number, number>>();

  /** A parent can overwrite a lexical cell itself before a later REF sees
   * its new SSA version. Prove a same-block scalar read/modify/write of the
   * exact version copied by VAL; merely reusing its register is not enough. */
  private valueFeedsParentRewrite(capture: DecodedInstruction, source: number): boolean {
    const block = this.ir.cfg.blockOfPc.get(capture.pc);
    const captured = this.closureEffects.valueAt(capture, source);
    if (block === undefined || captured === undefined) return false;
    let writes = this.scalarRewritesByBlock.get(block);
    if (!writes) {
      writes = new Map();
      this.scalarRewritesByBlock.set(block, writes);
      for (const op of this.ir.cfg.blocks[block]!.instructions) {
        const register = op.defs[0];
        if (op.defs.length !== 1 || register === undefined || !op.uses.includes(register)) continue;
        const def = ssaDefAt(this.ir.ssa, block, op.pc, register);
        const kind = def === undefined ? undefined : this.ir.ssa.values[def]?.op.kind;
        if (kind !== "binary" && kind !== "unary" && kind !== "length" && kind !== "concat") continue;
        const old = this.closureEffects.valueAt(op, register);
        if (old !== undefined) writes.set(old, op.pc);
      }
    }
    return (writes.get(captured) ?? -1) > capture.pc;
  }
  private readonly emitted = new RewindableMembership();
  private readonly loopsByHeader = new Map<number, NaturalLoop[]>();
  private readonly loopVisitKeys = new Map<NaturalLoop, number>();
  /** Blocks that are the exit (follow) of some natural loop. */
  private readonly loopFollows = new Set<number>();
  /** Loops whose AST is currently being emitted. Break/continue are only valid here. */
  private readonly emittingLoops: NaturalLoop[] = [];
  /** An exhaustion tail skipped by a different (inlined-return) exit. */
  private cyclicBlocks?: Set<number>;
  private readonly loopTails = new Map<NaturalLoop, {entry: number; follow: number; flag: string}>();
  private readonly consumed = new RewindableMembership();
  private lastRealReadPc?: Map<number, number>;
  private readonly blockRegisterUses = new Map<number, Map<number, BlockRegisterUse>>();
  private readonly registerUseIndexes = new WeakMap<readonly DecodedInstruction[], ReturnType<typeof indexRegisterUses>>();
  private readonly registerUseQueries = new WeakMap<readonly DecodedInstruction[], number>();
  private registerUseIndexBudget = 1_500_000;
  private readonly lastNonTableDefinition = new Map<number, Map<number, number>>();
  private readonly definitionUses = new Map<number | string, DefinitionUse>();
  private definitionVisitMarks?: Uint32Array;
  private definitionVisitEpoch = 0;
  private readonly definitionWalkWork = new Map<number, number>();
  private readonly definitionReadWitnesses = new Map<number, Int32Array>();
  private definitionWitnessBudget = 300_000;
  private phiNames = new Map<string, string>();
  private phiFamilyWritesAreComplete = true;
  private readonly phiInputs = new Map<number, string[]>();
  private readonly phiFamilies = new Map<string, Set<string>>();
  private readonly loopPhiNames = new Map<string, string>();
  private readonly declaredPhis = new Set<string>();
  /** Loop phis whose incoming value is never read (`blockId:register`). */
  private readonly deadLoopPhis = new Set<string>();
  private readonly scopeStack: Array<Set<string>> = [new Set()];
  private readonly openPacks = new Set<number>();
  private readonly terminalVarargReturns = new Set<number>();
  private readonly terminalVarargProducers = new Set<number>();
  private readonly terminalPathPackJoins = new Set<number>();
  private readonly terminalPathPackProducers = new Map<number, number>();
  private readonly activeTerminalPathPackJoins = new Set<number>();
  private pendingStack: PendingTable[] = [];
  /** Bare dynamic lookups forwarded to their consumer (not local reads).
   * Register reads share the original expression until materialization. */
  private readonly deferredGlobalReads = new WeakSet<Expression>();
  // Identity follows the actual fields array, including speculative copies.
  // Only a non-list field is ever spliced; the certified prefix is list-only.
  private readonly literalListPrefixes = new WeakMap<TableField[], number>();
  private readonly listFieldPrefixes = new WeakMap<TableField[], number>();
  private readonly fieldKeyIndexes = new WeakMap<TableField[], FieldKeyIndex>();
  private readonly editedFieldIndexes = new WeakSet<TableField[]>();
  private readonly stableFieldPrefixes = new WeakMap<TableField[], number>();
  private readonly fieldSnapshots = new WeakSet<Expression>();
  private readonly deferredFieldCopies = new WeakSet<TableField[]>();
  private readonly restoredFieldArrays = new WeakSet<TableField[]>();
  /** Closure locals that are assigned to a table field: used for method lifting. */
  private readonly closureFields = new Map<
    string,
    { fieldName: string; tableRegister: number; fn: Expression; params: string[]; isVararg: boolean }
  >();
  private readonly mainProto: Prototype | undefined;
  /** Repeated constant loads with proven capture identity and a dominating first load. */
  private readonly sharedClosureConstants = new Map<number, {pc: number; name: string; hoisted: boolean; factory?:string}>();
  private readonly closureEffects: ClosureEffects;
  private readonly parallelLocals: ReturnType<typeof parallelLocalDefinitions>;

  constructor(
    private readonly module: BytecodeModule,
    private readonly proto: Prototype,
    private readonly ir: FunctionIr,
    private readonly allocator: NameAllocator,
    private readonly captures: Map<number, CaptureBinding>,
    private readonly reconstructionNames: ReconstructionNames,
    private readonly family?: PrototypeFactories,
  ) {
    this.closureEffects = new ClosureEffects(module, proto, ir.cfg, ir.ssa);
    this.parallelLocals = parallelLocalDefinitions(proto, ir.cfg);
    for (const [index, loop] of ir.loops.entries()) {
      const siblings = this.loopsByHeader.get(loop.header) ?? [];
      siblings.push(loop);
      siblings.sort((a, b) => b.blocks.length - a.blocks.length);
      this.loopsByHeader.set(loop.header, siblings);
      this.loopVisitKeys.set(loop, -index - 1);
    }
    const requiredLoopPhis = new Set<string>();
    for (const loop of ir.loops) {
      const follow = this.loopFollow(loop);
      if (follow !== undefined) {
        this.loopFollows.add(follow);
      }
      // Phis for the for-loop machinery registers (FORNLOOP/FORGLOOP defs) and
      // phis whose incoming value is never read are dead: a later reuse of the
      // register must not inherit a name from the loop.
      const loopVarRegisters = new Set<number>();
      for (const insn of ir.cfg.blocks[loop.latch]?.instructions ?? []) {
        if (insn.opcode === Opcode.FORNLOOP || insn.opcode === Opcode.FORGLOOP) {
          for (const register of insn.defs) {
            loopVarRegisters.add(register);
          }
        }
      }
      for (const blockId of [loop.header, loop.latch]) {
        for (const phi of ir.ssa.phis.get(blockId) ?? []) {
          const key = `phi:${blockId}:${phi.register}`;
          if (loopVarRegisters.has(phi.register) || this.isDeadLoopPhi(loop, phi.register)) {
            this.deadLoopPhis.add(key);
          } else {
            requiredLoopPhis.add(key);
          }
        }
      }
    }
    // Shared headers can carry an inner loop's mutable iterator variable.
    // Being control machinery for the outer loop does not kill that phi.
    for (const key of requiredLoopPhis) this.deadLoopPhis.delete(key);
    this.indexTerminalOpenReturns();
    // Phi-to-phi edges carry the same register value across nested joins.
    // Destruct these connected phis into one lexical binding, declared at
    // the enclosing split, rather than unrelated locals in each arm.
    for (const phis of ir.ssa.phis.values()) {
      for (const phi of phis) {
        const key = `phi:${phi.block}:${phi.register}`;
        if (this.deadLoopPhis.has(key) || this.isTerminalVarargJoin(phi.block)) continue;
        let family = this.phiFamilies.get(key) ?? new Set([key]);
        this.phiFamilies.set(key, family);
        for (const operand of phi.operands) {
          const incoming = ir.ssa.values[operand.value];
          if (incoming?.op.kind !== "phi" || incoming.register !== phi.register) continue;
          const other = `phi:${incoming.block}:${incoming.register}`;
          if (this.deadLoopPhis.has(other) || this.isTerminalVarargJoin(incoming.block)) continue;
          const merged = this.phiFamilies.get(other) ?? new Set([other]);
          if (family === merged) continue;
          family = new Set([...family, ...merged]);
          for (const member of family) this.phiFamilies.set(member, family);
        }
      }
    }
    for (const phis of ir.ssa.phis.values()) for (const phi of phis) {
      const key = `phi:${phi.block}:${phi.register}`;
      if (this.deadLoopPhis.has(key) || this.isTerminalVarargJoin(phi.block)) continue;
      for (const operand of phi.operands) {
        const keys = this.phiInputs.get(operand.value) ?? [];
        keys.push(key);
        this.phiInputs.set(operand.value, keys);
      }
    }
    this.mainProto = module.prototypes[module.mainProtoId];
    const names = parameterNames(proto, this.allocator, fallbackParam);
    for (let i = 0; i < names.length; i++) {
      const name = names[i]!;
      this.params.push(name);
      this.declareInScope(name);
      this.env.set(i, { name, expression: ident(name), pinned: true });
    }
    this.indexSharedClosureConstants();
  }

  /** Separate identical reads of the function's immutable incoming varargs
   * need no scalar join. Different CALL packs must keep each producer in
   * its own arm. In either case leave the bytecode graph and its transfers
   * untouched; only change how a unique terminal consumer is rendered. */
  private indexTerminalOpenReturns(): void {
    const blocks = this.ir.cfg.blocks;
    let highestRef = -1;
    for (const insn of this.proto.instructions) {
      if (insn.capture?.type === CaptureType.REF) highestRef = Math.max(highestRef, insn.capture.source);
    }
    for (const join of blocks) {
      const first = join.instructions[0], ret = join.instructions.at(-1);
      if (join.unreachable || ret?.opcode !== Opcode.RETURN) continue;
      // An open return may close upvalues in the shared terminal block.
      // Render the producer as a tail expression on each path: Luau
      // evaluates it before closing the same frame, without a scalar phi.
      const directReturn = ret.b === 0 &&
        join.instructions.slice(0, -1).every(insn => insn.opcode === Opcode.CLOSEUPVALS);
      // A producer can run arbitrary code before the VM reads the sink's
      // frame. A source call with a nested producer evaluates its callee
      // and fixed arguments first, so none of those slots may be REF cells.
      const terminalCall = join.instructions.length === 2 && ret.b === 1 &&
        first?.call?.argumentCount === "multret" && first.call.resultCount === 0 && first.a > highestRef;
      const base = directReturn ? ret.a : terminalCall ? first!.a + 1 : undefined;
      if (base === undefined || base <= highestRef) continue;
      const predecessors = join.predecessors.map(id => blocks[id]!).filter(block => !block.unreachable);
      if (predecessors.length < 2) continue;
      const producers: DecodedInstruction[] = [];
      for (const block of predecessors) {
        if (block.successors.length !== 1 || block.successors[0] !== join.id) break;
        const tail = block.instructions.at(-1);
        if (tail?.opcode === Opcode.JUMPBACK) break;
        // JUMP / JUMPX are not rewritten or removed from the CFG. No source
        // operation can run between the fixed frame's pack read and return.
        let index = block.instructions.length - 1;
        if (tail?.opcode === Opcode.JUMP || tail?.opcode === Opcode.JUMPX) index--;
        // A terminal close has no source effect of its own: a source return
        // evaluates the pack before the frame closes its cells. Only skip
        // these here for a direct return, not before a further call.
        if (directReturn) {
          while (block.instructions[index]?.opcode === Opcode.CLOSEUPVALS) index--;
        }
        const producer = block.instructions[index];
        if (!producer || producer.a < base ||
            !(producer.call?.resultCount === "multret" ||
              (this.proto.isVararg && producer.opcode === Opcode.GETVARARGS && producer.b === 0))) break;
        producers.push(producer);
      }
      if (producers.length !== predecessors.length) continue;
      if (directReturn && producers.every(producer => producer.opcode === Opcode.GETVARARGS && producer.a === base)) {
        this.terminalVarargReturns.add(ret.pc);
        for (const producer of producers) this.terminalVarargProducers.add(producer.pc);
      } else {
        this.terminalPathPackJoins.add(join.id);
        for (const producer of producers) this.terminalPathPackProducers.set(producer.pc, join.id);
      }
    }
  }

  private isTerminalPathPackProducer(pc: number): boolean {
    const join = this.terminalPathPackProducers.get(pc);
    return join !== undefined && this.activeTerminalPathPackJoins.has(join);
  }

  private isTerminalVarargJoin(id: number): boolean {
    return this.terminalVarargReturns.has(this.ir.cfg.blocks[id]!.startPc);
  }

  private indexSharedClosureConstants(): void {
    const loads = new Map<number, DecodedInstruction[]>();
    for (const insn of this.proto.instructions) {
      if (insn.opcode !== Opcode.DUPCLOSURE) continue;
      const constant = this.proto.constants[insn.d];
      const child = constant?.kind === "closure" ? this.module.prototypes[constant.protoId] : undefined;
      if (!child) continue;
      const sites = loads.get(insn.d) ?? [];
      sites.push(insn);
      loads.set(insn.d, sites);
    }
    if (![...loads.values()].some(sites => sites.length > 1)) return;
    const feedsCapturedConstant = new Set<number>();
    for (let index = 0; index < this.proto.instructions.length; index++) {
      const capture = this.proto.instructions[index]!;
      if (capture.opcode !== Opcode.CAPTURE || capture.capture?.type !== CaptureType.VAL) continue;
      let ownerIndex = index - 1;
      while (ownerIndex >= 0 && this.proto.instructions[ownerIndex]!.opcode === Opcode.CAPTURE) ownerIndex--;
      if (this.proto.instructions[ownerIndex]?.opcode !== Opcode.DUPCLOSURE) continue;
      const value = this.closureEffects.root(this.closureEffects.valueAt(capture, capture.capture.source));
      const origin = value === undefined ? undefined : this.ir.ssa.values[value]?.instruction;
      if (origin?.opcode === Opcode.DUPCLOSURE) feedsCapturedConstant.add(origin.d);
    }
    const cyclic = findCyclicBlocks(this.ir.cfg);
    let factoryLocals=0;
    for (const [constant, sites] of loads) {
      if (sites.length < 2) continue;
      const first = sites[0]!;
      const home = this.ir.cfg.blockOfPc.get(first.pc);
      if (home === undefined || sites.some(s => !this.ir.dominators.dominates(home, this.ir.cfg.blockOfPc.get(s.pc)!))) continue;
      const hoisted = sites.some(s => this.ir.cfg.blockOfPc.get(s.pc) !== home);
      const signature = this.constantCaptureSignature(first);
      if (signature === undefined || sites.some(s => this.constantCaptureSignature(s) !== signature)) continue;
      // Preserve the literal lineage for a combined producer/consumer factory
      // recovery. A carrier result would hide the producer's initializer from
      // Luau's shouldShareClosure when it is captured by another constant.
      if (!signature && feedsCapturedConstant.has(constant)) continue;
      const repeating = this.proto !== this.mainProto || sites.some(s => cyclic.has(this.ir.cfg.blockOfPc.get(s.pc)!));
      if ((hoisted || signature) && repeating) continue;
      // A harmless source prefix cannot prove main's host environment or the
      // captures already cached by an earlier activation of the loaded module.
      // Every load must retain its native VM check, including captured loads.
      // A carrier first created in the entry block is already in the owner's
      // lexical root and remains visible in dominated branches. Other captured
      // cross-block cases need a separate scope proof; do not move creation.
      if ((hoisted && Boolean(signature) && home !== this.ir.cfg.entry) ||
          this.proto.maxStackSize + this.sharedClosureConstants.size + factoryLocals + sites.length + 1 > 180) continue;
      // PC order is not execution order. Follow predecessor edges back to the
      // dominating load, including acyclic detours outside the lexical interval.
      if (sites.slice(1).some(site => !this.everyInstructionBefore(site,
        i => this.closureEffects.neutral(i, false), first))) continue;
      // The closed carrier may deliberately resist inlining; it still has one
      // native constant pool, independently of its number of activations.
      const factory = this.allocator.reserve(signature ? "closureFactory" : "sharedFunctionFactory");
      factoryLocals += sites.length + 1;
      const name = this.allocator.reserve(signature ? "closureValue" : "sharedFunction");
      this.sharedClosureConstants.set(constant, {pc: first.pc, name, hoisted, factory});
    }
    for (const [constant, sites] of loads) {
      if (sites.length < 2 || this.sharedClosureConstants.has(constant)) continue;
      const remaining = sites.filter(site => !this.isGuaranteedCacheMiss(site, this.capturesAfter(site.pc)));
      if (remaining.length <= 1) continue;
      this.reconstructionNames.identityDiagnostic("closure-identity-unresolved", this.proto.id, sites[0]!.pc,
        `K${constant} has multiple closure loads without a proved common environment/capture lifetime. ` +
        "Separate source literals may change function identity; this region requires further reconstruction support.");
    }
  }

  /** Check every path ending immediately before end, optionally stopping after
   * a dominating instruction. A block may be revisited with a larger PC bound. */
  private everyInstructionBefore(end: DecodedInstruction, accept: (i: DecodedInstruction) => boolean,
    start?: DecodedInstruction): boolean {
    const cfg = this.ir.cfg;
    const startBlock = start ? cfg.blockOfPc.get(start.pc) : undefined;
    const pending = [{block: cfg.blockOfPc.get(end.pc)!, limit: end.pc}];
    const checked = new Map<number, number>();
    while (pending.length) {
      const {block: id, limit} = pending.pop()!;
      const block = cfg.blocks[id]!;
      if (block.unreachable || (checked.get(id) ?? -1) >= limit) continue;
      const previous = checked.get(id) ?? -1;
      checked.set(id, limit);
      for (const instruction of block.instructions) {
        if (instruction.pc >= limit) break;
        if (instruction.pc < previous || (id === startBlock && instruction.pc <= start!.pc)) continue;
        if (!accept(instruction)) return false;
      }
      if (id !== startBlock)
        for (const parent of block.predecessors) pending.push({block: parent, limit: Infinity});
    }
    return true;
  }

  private constantCaptureSignature(insn: DecodedInstruction): string | undefined {
    const constant = this.proto.constants[insn.d];
    const child = constant?.kind === "closure" ? this.module.prototypes[constant.protoId] : undefined;
    const captures = this.capturesAfter(insn.pc);
    if (!child || captures.length !== child.numUpvalues) return undefined;
    const signature: string[] = [];
    for (const cap of captures) {
      // REF/UPVAL forwarding may designate a mutable cell; it needs a separate
      // proof across parent activations. Self captures also need cache modeling.
      if (cap.capture?.type !== CaptureType.VAL || cap.capture.source === insn.a) return undefined;
      const home = this.ir.cfg.blockOfPc.get(cap.pc)!;
      let value = ssaUseAt(this.ir.ssa, home, cap.pc, cap.capture.source);
      const seen = new Set<number>();
      while (value !== undefined && !seen.has(value)) {
        seen.add(value);
        const op = this.ir.ssa.values[value]?.op;
        if (op?.kind !== "move") break;
        value = op.source;
      }
      if (value === undefined) return undefined;
      // A main-chunk vararg remains a runtime lexical value when the carrier
      // is recompiled. It need not be raw-equal to itself: the native constant
      // checks that on every load (including NaN), and never invokes __eq.
      // Literal NaNs remain excluded: embedding/folding a literal could erase
      // the capture entirely. Other unknown producers need their own proof
      // that recompilation retains the original captured value.
      const runtimeArgument = this.proto === this.mainProto && this.ir.ssa.values[value]?.op.kind === "vararg";
      if (!runtimeArgument && !this.isRawReflexiveCapture(value)) return undefined;
      const definition = this.ir.ssa.values[value];
      const load = definition?.instruction;
      const shared = load?.opcode === Opcode.DUPCLOSURE ? this.sharedClosureConstants.get(load.d) : undefined;
      // SSA versions distinguish definitions, not objects. Two proven aliases
      // of an already indexed owner/K constant capture the same closure. Do not
      // canonicalize a carrier's result: it may be a fresh environment clone.
      signature.push(shared && !shared.factory ? `closure:${this.proto.id}:${load!.d}` : `ssa:${value}`);
    }
    return signature.join(",");
  }

  private isRawReflexiveCapture(value: number): boolean {
    const op = this.ir.ssa.values[value]?.op;
    if (!op) return false;
    switch (op.kind) {
      case "new-table": case "dup-table": case "closure": return true;
      case "immediate": return !Number.isNaN(op.value);
      case "constant": {
        const constant = this.proto.constants[op.constantIndex];
        if (!constant) return false;
        switch (constant.kind) {
          case "nil": case "boolean": case "string": case "integer": case "closure": return true;
          case "number": return !Number.isNaN(constant.value);
          case "vector": return [constant.x, constant.y, constant.z, constant.w].every(n => !Number.isNaN(n));
          default: return false;
        }
      }
      // Matching SSA IDs alone do not prove rawequal(v, v): numeric/vector
      // NaNs compare unequal. Do not inject == guards, which can invoke __eq.
      default: return false;
    }
  }

  /** Index of the first decoded instruction strictly after the given pc.
   * Instructions are ordered by bytecode pc, including AUX-width opcodes.
   * Binary search avoids rescanning the entire function for every closure
   * and FASTCALL fallback.
   */
  private firstInstructionAfter(pc: number): number {
    return firstInstructionAtOrAfter(this.proto.instructions, pc + 1);
  }

  build(): Statement[] {
    const acyclic = lowerOverlappingDag(this.ir.cfg, this.ir.postDominators, this.params, this.allocator);
    if (acyclic) return acyclic;
    const declarations: Statement[] = [...this.sharedClosureConstants.values()].filter(s => s.hoisted && !s.factory)
      .map(s => ({kind: "local", names: [s.name], values: []}));
    const body = block([...declarations, ...this.emitRange(0, undefined, new Set())]);
    // Only source placement proves a bare return redundant. A physically
    // last bytecode RETURN can be an early exit from a shuffled loop body.
    const tail = body.statements.at(-1);
    if (tail?.kind === "return" && tail.values.length === 0) body.statements.pop();
    if (this.refCells.size) {
      // REF is evidence of a mutable cell even when earlier stores disappeared
      // from bytecode. Preserve a written local if no actual writes survived;
      // otherwise Luau can fold a literal capture and share fresh closures.
      for (const binding of analyzeBindings(body).bindings) {
        const declaration = binding.declaration;
        if (binding.depth !== 0 || !this.refCells.has(binding.name) || !binding.captured || binding.writes.length ||
            declaration.kind !== "local" || declaration.names.length !== 1 || declaration.values.length !== 1) continue;
        const index = binding.scope.statements.indexOf(declaration);
        if (index < 0) continue;
        binding.scope.statements.splice(index, 1, {...declaration, values: []},
          {kind: "assign", targets: [ident(binding.name)], values: declaration.values});
      }
    }
    return body.statements;
  }

  // ------------------------------------------------------------------ scopes

  private pushScope(): void {
    this.scopeStack.push(new Set());
  }

  private popScope(): void {
    this.scopeStack.pop();
  }

  private declareInScope(name: string): void {
    this.scopeStack[this.scopeStack.length - 1]!.add(name);
  }

  private isDeclaredInScope(name: string): boolean {
    for (const scope of this.scopeStack) {
      if (scope.has(name)) {
        return true;
      }
    }
    return false;
  }

  // ------------------------------------------------------------- block walk

  private emitRange(start: number, stop: number | undefined, visited: Set<number>): Statement[] {
    // Loop follows are canonicalized through pure jump adapters. An enclosing
    // arm may still name that adapter as its boundary; recognize the same
    // boundary after a nested loop resumes at its canonical destination.
    const requestedStop = stop;
    stop = stop === undefined ? undefined : followPureJumps(this.ir.cfg, stop);
    const statements: Statement[] = [];
    let current: number | undefined = start;
    let directTransfer = true;
    while (current !== undefined) {
      const exit = this.loopExit(current);
      if (exit) { if (directTransfer) statements.push(...exit); break; }
      const activeLoop = this.currentLoop();
      if (activeLoop && current === this.loopFollow(activeLoop)) {
        // A nested conditional may have its own follow beyond this region.
        // Crossing the enclosing loop exit is a break, never permission to
        // emit the post-loop statements inside one alternative.
        if (directTransfer) statements.push({ kind: "break" });
        break;
      }
      if (current === requestedStop || current === stop) break;
      if (visited.has(current) || this.emitted.has(current)) {
        // An earlier nested guard may already have emitted the same bare
        // RETURN for a different edge. The return is terminal and its fixed
        // inputs belong to the current path, not the earlier guard.
        const shared = this.ir.cfg.blocks[current];
        const ret = shared?.instructions.at(-1);
        if (!activeLoop && directTransfer && !visited.has(current) && shared &&
            !shared.unreachable && shared.predecessors.length > 1 && ret?.opcode === Opcode.RETURN &&
            ret.b !== 0 && !this.consumed.has(ret.pc) &&
            shared.instructions.slice(0, -1).every(i => i.opcode === Opcode.NOP)) {
          appendStatements(statements, this.emitStraight(shared));
          break;
        }
        const loop = this.currentLoop();
        if (loop && this.loopTails.has(loop) && current === loop.header) statements.push({kind: "continue"});
        break;
      }
      const block = this.ir.cfg.blocks[current];
      if (!block || block.unreachable) {
        break;
      }
      // A synthetic, stepless numeric region is entered through its prep.
      // Its body may also be the shared return of an unrelated path. An
      // edge to that body must not replay the prep or use stale loop slots.
      const loop: NaturalLoop | undefined = this.loopsByHeader.get(current)?.find(candidate =>
        (candidate.kind !== "numeric-for" || candidate.backEdges.length !== 0) &&
        !visited.has(this.loopVisitKeys.get(candidate)!));
      if (loop) {
        visited.add(this.loopVisitKeys.get(loop)!);
        appendStatements(statements, this.emitLoop(loop, visited));
        current = this.scopedExitContinuations.get(loop) ?? this.loopFollow(loop);
        if (activeLoop && loop !== activeLoop && current === activeLoop.header &&
            (activeLoop.kind === "infinite" || current !== requestedStop && current !== stop)) {
          // A completed inner loop can return directly to the outer test.
          // An infinite outer header is a true backedge even when an arm
          // also uses it as the boundary. Keep that transfer in this arm;
          // another arm can own the statements printed after it.
          statements.push({kind: "continue"});
          break;
        }
        directTransfer = true;
        continue;
      }
      const preparedLoop = this.preparedLoop(block);
      if (preparedLoop && !visited.has(this.loopVisitKeys.get(preparedLoop)!)) {
        appendStatements(statements, this.emitStraight(block));
        visited.add(this.loopVisitKeys.get(preparedLoop)!);
        appendStatements(statements, this.emitLoop(preparedLoop, visited));
        current = this.loopFollow(preparedLoop);
        if (activeLoop && preparedLoop !== activeLoop && current === activeLoop.header &&
            ((current !== requestedStop && current !== stop) ||
             this.preparedDirectlyResumesOuter(block, preparedLoop, activeLoop))) {
          // A completed inner loop can return directly to the outer test.
          // An infinite outer header is a true backedge even when an arm
          // also uses it as the boundary. Keep that transfer in this arm;
          // another arm can own the statements printed after it.
          statements.push({kind: "continue"});
          break;
        }
        directTransfer = true;
        continue;
      }
      const terminalPrep = this.emitReturningNumericPrep(block);
      if (terminalPrep) {
        appendStatements(statements, terminalPrep);
        break;
      }
      const exhaustedPrep = this.emitCloseOnlyNumericPrep(block) ??
        this.emitStepLessNumericBody(block, visited);
      if (exhaustedPrep) {
        appendStatements(statements, exhaustedPrep.statements);
        current = exhaustedPrep.follow;
        directTransfer = true;
        continue;
      }
      const branch = this.tryIf(block, stop, visited);
      if (branch) {
        // Value/boolean guards can emit their prelude without emitStraight.
        // Once committed, a backedge must not emit that prelude a second time.
        this.emitted.add(block.id);
        appendStatements(statements, branch.statements);
        if (endsControl(branch.statements)) break;
        current = branch.follow;
        // A structured if's alternatives already own their exit transfers.
        // Its join is not a new edge that exits the surrounding loop.
        directTransfer = !branch.followIsJoin;
        continue;
      }
      appendStatements(statements, this.emitStraight(block));
      if (activeLoop && block.id === activeLoop.latch &&
          (activeLoop.kind === "numeric-for" || activeLoop.kind === "generic-for")) {
        // Reaching the iterator latch ends this iteration. In a branch
        // whose join is elsewhere, implicit fallthrough would execute that
        // other region instead of advancing the iterator.
        statements.push({ kind: "continue" });
        break;
      }
      if (block.successors.length === 0) {
        break;
      }
      if (block.successors.length === 1) {
        const successor = block.successors[0]!;
        const loop = this.currentLoop();
        const last = block.instructions.at(-1);
        if (loop && (last?.opcode === Opcode.JUMP || last?.opcode === Opcode.JUMPX || last?.opcode === Opcode.JUMPBACK)) {
          if (successor === loop.header || this.isPureLoopLatch(successor, loop)) {
            statements.push({ kind: "continue" });
            break;
          }
          // An enclosing diamond can own a detached exit suffix. Jumping
          // to its exclusive stop is a join, not an early break; the caller
          // still has to emit the work between that join and the loop exit.
          const joinsDetachedArm = successor === stop && successor !== this.loopFollow(loop);
          if (!this.loopTails.has(loop) && !joinsDetachedArm && !loop.blocks.includes(successor) && !this.hasExternalExitWork(successor, loop)) {
            statements.push({ kind: "break" });
            current = undefined;
            continue;
          }
        }
        // A pure control stub that jumps to the loop we are emitting is a
        // `break`, even when it is not part of the natural loop (blocks that
        // never reach the latch are excluded from the loop body).
        if (
          (last?.opcode === Opcode.JUMP || last?.opcode === Opcode.JUMPX) &&
          successor === stop &&
          stop !== undefined &&
          loop !== undefined &&
          this.loopFollow(loop) === stop &&
          block.instructions.every((insn) => isControlOnly(insn.opcode))
        ) {
          statements.push(...(this.loopExit(successor) ?? [{ kind: "break" } as Statement]));
          current = undefined;
          continue;
        }
        current = successor;
        directTransfer = true;
        continue;
      }
      break;
    }
    return statements;
  }

  // ------------------------------------------------------------------ loops

  /** A natural loop excludes arms that never reach its backedge. They can
   * return, or perform writes and effects before the shared follow. Preserve
   * that work on a linear exit or when a bounded acyclic suffix converges
   * at the same follow. Pure adapters retain the immediate-break fast path;
   * reentry is excluded. */
  private hasExternalExitWork(start: number, loop: NaturalLoop): boolean {
    const follow = this.loopFollow(loop), seen = new Set<number>();
    let current = start;
    let hasWork = false;
    while (!seen.has(current)) {
      if (current === follow) return hasWork;
      if (loop.blocks.includes(current)) return false;
      seen.add(current);
      const basic = this.ir.cfg.blocks[current];
      if (!basic || basic.unreachable) return false;
      if (basic.instructions.at(-1)?.opcode === Opcode.RETURN) return true;
      hasWork ||= basic.instructions.some(insn => insn.opcode !== Opcode.NOP && !isControlOnly(insn.opcode));
      if (basic.successors.length !== 1) {
        const suffix=follow===undefined?undefined:this.sharedLoopCompletionBlocks(loop,start,follow,40);
        return Boolean(suffix&&[...suffix].some(id=>this.ir.cfg.blocks[id]!.instructions
          .some(insn=>insn.opcode!==Opcode.NOP&&!isControlOnly(insn.opcode))))||
          this.isTerminalLoopArm(start,loop,follow);
      }
      current = basic.successors[0]!;
    }
    return false;
  }

  /** A detached exit can branch to several real function returns. Keep
   * it transactional like a linear early return, so shared return blocks
   * can still be emitted from the normal continuation. */
  private isTerminalLoopArm(start: number, loop: NaturalLoop, follow: number | undefined): boolean {
    // An open pack with a single owning return may have several
    // separate argument-setup diamonds. Admit a larger bounded proof
    // only when a real postdominating block owns that exact producer.
    let bound = 12;
    let join = start;
    const chain = new Set<number>();
    while (!chain.has(join) && chain.size < 12) {
      chain.add(join);
      const b = this.ir.cfg.blocks[join];
      if (!b || join === follow || loop.blocks.includes(join)) break;
      const terminal = b.instructions.at(-1);
      const producer = b.instructions.at(-2);
      if (terminal?.opcode === Opcode.RETURN && terminal.b === 0 &&
          producer?.call?.resultCount === "multret" && producer.a === terminal.a) {
        bound = 24;
        break;
      }
      const parent = this.ir.postDominators.ipdom[join];
      if (parent === undefined || parent < 0) break;
      join = parent;
    }
    const state = new Map<number, "visiting" | "returned">();
    const visit = (id: number): boolean => {
      if (id === follow || loop.blocks.includes(id)) return false;
      const known = state.get(id);
      if (known) return known === "returned";
      if (state.size >= bound) return false;
      const b = this.ir.cfg.blocks[id];
      if (!b || b.unreachable) return false;
      state.set(id, "visiting");
      if (b.instructions.at(-1)?.opcode !== Opcode.RETURN &&
          (b.successors.length === 0 || !b.successors.every(visit))) return false;
      state.set(id, "returned");
      return true;
    };
    return visit(start);
  }

  private loopExit(target: number): Statement[] | undefined {
    const loop = this.currentLoop();
    const tail = loop && this.loopTails.get(loop);
    if (!tail || (target !== tail.entry && target !== tail.follow)) return undefined;
    return [
      ...(target === tail.follow ? [{kind: "assign", targets: [ident(tail.flag)], values: [lit(false)]} as Statement] : []),
      {kind: "break"},
    ];
  }

  private readonly earlyReturnRepeatShapes = new Map<NaturalLoop, {
    early: BasicBlock; check: BasicBlock; update: BasicBlock; follow: number;
  } | undefined>();

  /** A post-tested capture loop may be classified as while because its
   * header's only exterior edge is an early function return. Its second
   * guard, not the return, owns the completing iteration and continuation. */
  private earlyReturnRepeatShape(loop: NaturalLoop): {
    early: BasicBlock; check: BasicBlock; update: BasicBlock; follow: number;
  } | undefined {
    if (loop.kind !== "while" || loop.blocks.length !== 3 || loop.backEdges.length !== 1) return;
    if (this.earlyReturnRepeatShapes.has(loop)) return this.earlyReturnRepeatShapes.get(loop);
    this.earlyReturnRepeatShapes.set(loop, undefined);
    const cfg=this.ir.cfg, header=cfg.blocks[loop.header]!, latch=cfg.blocks[loop.latch]!;
    const guard=header.instructions.at(-1);
    if (!guard || ![Opcode.JUMPIF,Opcode.JUMPIFNOT].includes(guard.opcode) ||
        header.successors.length!==2 || loop.backEdges[0]!.from!==latch.id) return;
    const early=cfg.blocks[header.successors.find(id=>!loop.blocks.includes(id))??-1];
    const check=cfg.blocks[header.successors.find(id=>loop.blocks.includes(id))??-1];
    if (!early || !check || check===latch || check.id===header.id ||
        early.predecessors.length!==1 || early.predecessors[0]!==header.id ||
        early.successors.length || check.predecessors.length!==1 || check.predecessors[0]!==header.id ||
        check.successors.length!==2 || !check.successors.includes(latch.id) ||
        !isCompare(check.instructions.at(-1)!.opcode)) return;
    const update=cfg.blocks[check.successors.find(id=>!loop.blocks.includes(id))??-1];
    if(!update || update===early || update.predecessors.length!==1 || update.predecessors[0]!==check.id ||
       update.successors.length!==1 || loop.blocks.includes(update.successors[0]!))return;
    const follow=update.successors[0]!, next=cfg.blocks[follow]!;
    if(next===early||next.predecessors.length!==1||next.predecessors[0]!==update.id)return;
    const content=(b:BasicBlock)=>b.instructions.filter(i=>i.opcode!==Opcode.NOP);
    const terminal=content(early), cycle=content(latch), effect=content(update);
    const [close,ret]=terminal, [latchClose,back]=cycle, [arithmetic,jump]=effect;
    if(terminal.length!==2||close?.opcode!==Opcode.CLOSEUPVALS||ret?.opcode!==Opcode.RETURN||ret.b!==1||
       cycle.length!==2||latchClose?.opcode!==Opcode.CLOSEUPVALS||latchClose.a!==close.a||
       back?.opcode!==Opcode.JUMPBACK||latch.successors.length!==1||latch.successors[0]!==header.id||
       effect.length!==2||arithmetic?.opcode!==Opcode.ADDK||arithmetic.a!==arithmetic.b||
       arithmetic.a!==close.a||jump?.opcode!==Opcode.JUMP||
       content(next)[0]?.opcode!==Opcode.CLOSEUPVALS||content(next)[0]!.a!==close.a)return;
    const refs=header.instructions.filter(i=>i.capture?.type===CaptureType.REF&&i.capture.source>=close.a);
    if(refs.length!==1||refs[0]!.capture!.source!==close.a||
       !header.instructions.some(i=>i.pc<refs[0]!.pc&&i.defs.includes(close.a))||
       check.instructions.slice(0,-1).some(i=>i.defs.includes(close.a)||i.capture))return;
    this.liveness??=computeLiveness(cfg);
    if(this.liveness.liveIn[follow]?.has(close.a))return;
    const shape={early,check,update,follow};
    this.earlyReturnRepeatShapes.set(loop,shape);
    return shape;
  }

  private emitLoop(loop: NaturalLoop, visited: Set<number>): Statement[] {
    // Read iterator inputs before exit-phi declarations reuse those VM
    // slots for values that exist only after the loop.
    const numericInputs = loop.kind === "numeric-for" ? this.numericInputs(loop) : undefined;
    const genericInputs = loop.kind === "generic-for" ? this.genericInputs(loop) : undefined;
    const follow = this.loopFollow(loop);
    const normalEdge = loop.kind === "numeric-for" || loop.kind === "generic-for"
      ? this.ir.cfg.blocks[loop.latch]?.fallthrough
      : loop.kind === "while" ? this.ir.cfg.blocks[loop.header]?.successors.find(id => !loop.blocks.includes(id))
      : loop.kind === "repeat" ? this.ir.cfg.blocks[loop.testBlock ?? loop.latch]?.successors.find(id => !loop.blocks.includes(id))
      : undefined;
    const normal = this.earlyReturnRepeatShape(loop)?.follow ?? this.terminalGenericFollow(loop) ??
      (normalEdge === undefined ? undefined : followPureJumps(this.ir.cfg, normalEdge));
    const declarations: Statement[] = [];
    if (normal !== undefined && follow !== undefined && normal !== follow) {
      const flag = this.allocator.reserve("runTail");
      this.declareInScope(flag);
      declarations.push({kind: "local", names: [flag], values: [lit(true)], syntheticLoopTail: true});
      this.loopTails.set(loop, {entry: normal, follow, flag});
      this.declareJoinPhis(follow, declarations);
    }
    const written = new Set(loop.blocks.flatMap(id => this.ir.cfg.blocks[id]!.instructions.flatMap(insn => insn.defs)));
    for (const register of written) {
      const binding = this.env.get(register);
      if (binding?.name && binding.pinned && !binding.alias) {
        // Copies made before the loop retain its entry value. Taking this
        // snapshot at the first body write would repeat it every iteration
        // and incorrectly make those copies track the loop-carried cell.
        declarations.push(...this.snapshotRegisterAliases(register, binding.name));
      }
      if (binding?.name && binding.pinned && !binding.alias && !binding.forwardRef &&
          this.isDeadLoopPhi(loop, register, false)) {
        // This physical slot is overwritten on every path before its entry
        // value is read. Copies in other registers (or by-value captures)
        // still own that old value. Do not let a later branch phi adopt its
        // lexical name merely because the VM reused the same register number.
        this.env.set(register, {...binding, alias: true});
      }
    }
    const tail = this.loopTails.get(loop);
    const completion = tail && this.sharedLoopCompletionBlocks(loop, tail.entry, tail.follow);
    const previouslyEmitted = completion && new Set([...completion].filter(id => this.emitted.has(id)));
    this.emittingLoops.push(loop);
    const entryEnv = new Map(this.env);
    let statements: Statement[];
    try {
      statements = this.emitStructuredLoop(loop, visited, numericInputs, genericInputs);
      const merged = new Set((follow === undefined ? [] : this.ir.ssa.phis.get(follow) ?? []).map(phi => phi.register));
      // Terminal alternatives do not belong to the natural loop. Their writes
      // must not leak into the normal exit, except through an explicit phi.
      const closeLevel = [...entryEnv.values(), ...this.env.values()].some(binding => binding.forwardRef)
        ? this.completingCloseLevel(loop, normal ?? follow) : Infinity;
      for (const [register, binding] of entryEnv) {
        const completing = this.env.get(register);
        // CAPTURE REF opens a cell even though it is not a register write.
        // Keep writes after the loop attached to the enclosing binding if
        // the loop pinned the same local and no completing path closes it.
        // A zero-trip path still owns that same local, just without a new closure.
        const opened = register < closeLevel && binding.name && binding.pinned && !binding.alias &&
          completing?.forwardRef && !completing.alias && completing.name === binding.name &&
          this.isDeclaredInScope(binding.name);
        if (!written.has(register) && !merged.has(register))
          this.env.set(register, opened ? {...binding, forwardRef: true} : binding);
        // A terminal return may close a cell while the completing iteration
        // keeps it open. Emitting that terminal path must not close the normal
        // exit's cell. Only restore an entry cell if no completing path closes
        // its register; a new iteration-local cell cannot inherit this lifetime.
        if (binding.forwardRef && register < closeLevel && this.env.get(register)?.name === binding.name)
          this.env.set(register, {...binding});
      }
    } finally {
      this.emittingLoops.pop();
    }
    if (tail) {
      // A bypass can have emitted a common completion block inside the
      // loop body, where it also clears runTail. Native exhaustion still
      // owns that block on its disjoint path. Reopen the bounded tail
      // region instead of treating those previously emitted writes as done.
      for (const id of completion ?? []) {
        if (previouslyEmitted?.has(id) || !this.emitted.delete(id)) continue;
        for (const op of this.ir.cfg.blocks[id]!.instructions) this.consumed.delete(op.pc);
      }
      const previousExhaustion = this.iteratorExhaustion;
      const latch = this.ir.cfg.blocks[loop.latch]?.instructions.at(-1);
      this.iteratorExhaustion = loop.kind === "generic-for" && latch?.opcode === Opcode.FORGLOOP
        ? {entry: tail.entry, base: latch.a} : undefined;
      this.pushScope();
      let body: Statement[];
      try {
        body = this.emitRange(tail.entry, tail.follow, new Set(visited));
      } finally {
        this.popScope();
        this.iteratorExhaustion = previousExhaustion;
      }
      statements.push({kind: "if", test: ident(tail.flag), consequent: block(body), branches: []});
      for (const phi of this.ir.ssa.phis.get(tail.follow) ?? []) {
        const name = this.phiNames.get(`phi:${tail.follow}:${phi.register}`);
        if (name) this.bindPhi(phi.register, name);
      }
    }
    return [...declarations, ...statements];
  }

  private sharedLoopCompletionBlocks(loop: NaturalLoop, entry: number, follow: number, limit=24): Set<number> | undefined {
    const checked = new Map<number, "visiting" | "done">();
    const visit = (id: number): boolean => {
      if (id === follow) return true;
      if (checked.has(id)) return checked.get(id) === "done";
      if (checked.size >= limit || loop.blocks.includes(id)) return false;
      const block = this.ir.cfg.blocks[id];
      if (!block || block.unreachable) return false;
      checked.set(id, "visiting");
      if (block.successors.length === 0 || !block.successors.every(visit)) return false;
      checked.set(id, "done");
      return true;
    };
    return visit(entry) ? new Set(checked.keys()) : undefined;
  }

  /** Lowest cell closed on a path that can reach the continuation. Natural
   * loops exclude both terminal returns and break-only blocks: only the former
   * may be ignored when restoring the completing path's cell lifetime. */
  private completingCloseLevel(loop: NaturalLoop, follow: number | undefined): number {
    if (follow === undefined) return 0;
    const reachable = new Set<number>();
    const continuation = this.loopFollow(loop);
    const pending = [loop.header];
    while (pending.length) {
      const id = pending.pop()!;
      // Do not walk through the caller continuation into a later enclosing
      // iteration: those closes belong to a different dynamic activation.
      if (id === follow || id === continuation || reachable.has(id)) continue;
      reachable.add(id);
      pending.push(...this.ir.cfg.blocks[id]!.successors);
    }
    const completing = new Set<number>();
    pending.push(follow);
    let level = Infinity;
    while (pending.length) {
      const id = pending.pop()!;
      if (completing.has(id) || (id !== follow && !reachable.has(id))) continue;
      completing.add(id);
      const basic = this.ir.cfg.blocks[id]!;
      if (id !== follow) for (const insn of basic.instructions)
        if (insn.opcode === Opcode.CLOSEUPVALS) level = Math.min(level, insn.a);
      pending.push(...basic.predecessors);
    }
    return level;
  }

  private emitStructuredLoop(loop: NaturalLoop, visited: Set<number>, numericInputs: NumericInputs | undefined,
    genericInputs: GenericInputs | undefined): Statement[] {
    const statements = this.emitLoopStatements(loop, visited, numericInputs, genericInputs);
    const hoists = this.loopHoists.get(loop);
    this.loopHoists.delete(loop);
    return hoists?.length ? this.hoistLoopLocals(loop, statements, hoists) : statements;
  }

  /** A value defined in a loop body and read after the loop needs a binding
   * that outlives the body. A `repeat` or `while true` body dominates its
   * exit, so no phi exists to carry it: declare the local before the loop and
   * assign it inside. A local captured inside the body stays fresh for each
   * iteration and is copied to an outer binding instead. */
  private hoistLoopLocals(loop: NaturalLoop, statements: Statement[], hoists: Array<{ register: number; binding: Binding }>): Statement[] {
    const wanted = new Set(hoists.map(hoist => hoist.binding.name!));
    const captured = new Set(analyzeBindings(block(statements)).bindings
      .filter(binding => binding.depth === 0 && binding.captured && wanted.has(binding.name) && binding.declaration.kind === "local")
      .map(binding => binding.name));
    const outerNames = new Map<string, string>();
    for (const name of captured) outerNames.set(name, this.allocator.reserve(name));
    const declared: string[] = [...outerNames.values()];
    const rewrite = (body: Block): Block => ({ ...body, statements: body.statements.flatMap((statement): Statement[] => {
      if (statement.kind === "local" && statement.names.some(name => wanted.has(name))) {
        const copies: Statement[] = statement.names.filter(name => captured.has(name))
          .map(name => ({ kind: "assign", targets: [ident(outerNames.get(name)!)], values: [ident(name)] }));
        if (statement.names.some(name => captured.has(name))) return [statement, ...copies];
        declared.push(...statement.names);
        return statement.values.length === 0 ? []
          : [{ kind: "assign", targets: statement.names.map(name => ident(name)), values: statement.values }];
      }
      switch (statement.kind) {
        case "while": case "repeat": case "numeric-for": case "generic-for": case "do":
          return [{ ...statement, body: rewrite(statement.body) }];
        case "if":
          return [{ ...statement, consequent: rewrite(statement.consequent),
            branches: statement.branches.map(branch => ({ ...branch, body: rewrite(branch.body) })),
            alternate: statement.alternate ? rewrite(statement.alternate) : undefined }];
        default:
          return [statement];
      }
    }) });
    const rewritten = rewrite(block(statements)).statements;
    // The declaration-time copy is the fallback for exits that do not
    // share a latch. In a single-block numeric loop, a final write that
    // still owns the open REF cell reaches the normal exit on every trip.
    // Export it at the latch without hoisting the captured cell itself:
    // closures must retain their existing scope and allocation.
    const numeric = rewritten.at(-1);
    if (loop.kind === "numeric-for" && loop.header === loop.latch && loop.blocks.length === 1 &&
        numeric?.kind === "numeric-for") {
      const lane = this.ir.cfg.blocks[loop.latch]!.instructions;
      const step = lane.at(-1), finalWrite = lane.at(-2);
      const body = numeric.body.statements;
      const index = body.length - (body.at(-1)?.kind === "continue" ? 2 : 1);
      const emittedWrite = body[index];
      if (step?.opcode === Opcode.FORNLOOP && finalWrite?.defs.length === 1 &&
          emittedWrite?.kind === "assign" && emittedWrite.targets.length === 1) {
        const register = finalWrite.defs[0]!;
        const { binding } = hoists.find(hoist => hoist.register === register) ?? {};
        const target = emittedWrite.targets[0];
        const outer = binding?.name && outerNames.get(binding.name);
        if (register < step.a && binding?.forwardRef && outer &&
            target?.kind === "identifier" && target.name === binding.name) {
          body.splice(index + 1, 0, { kind: "assign", targets: [ident(outer)], values: [ident(target.name)] });
        }
      }
    }
    for (const name of declared) this.declareInScope(name);
    for (const { register, binding } of hoists) {
      const name = outerNames.get(binding.name!) ?? binding.name!;
      this.env.set(register, { name, expression: ident(name), pinned: true });
    }
    return declared.length ? [{ kind: "local", names: declared, values: [] }, ...rewritten] : rewritten;
  }

  private iteratorExhaustion?: { entry: number; base: number };
  private readonly loopHoists = new Map<NaturalLoop, Array<{ register: number; binding: Binding }>>();
  private liveness?: Liveness;

  private liveAfterLoop(loop: NaturalLoop, register: number): boolean {
    const follow = this.scopedExitContinuations.get(loop) ?? this.loopFollow(loop);
    if (follow === undefined) return false;
    // A phi at the exit already owns the register on every path.
    if (this.ir.ssa.phis.get(follow)?.some(phi => phi.register === register)) return false;
    this.liveness ??= computeLiveness(this.ir.cfg);
    return this.liveness.liveIn[follow]?.has(register) ?? false;
  }

  private emitLoopStatements(loop: NaturalLoop, visited: Set<number>, numericInputs: NumericInputs | undefined,
    genericInputs: GenericInputs | undefined): Statement[] {
    const header = this.ir.cfg.blocks[loop.header]!;
    const declarations = this.hoistLoopPhis(loop);
    // The exit phi owns the value even when a write before the first REF
    // capture is not itself a phi operand. Keep every write to this open
    // cell in the same binding through the completing numeric loop.
    const follow = this.loopFollow(loop);
    const prep = numericInputs?.prep ?? genericInputs?.prep;
    const generic = loop.kind === "generic-for" && prep?.opcode === Opcode.FORGPREP;
    const numeric = loop.kind === "numeric-for" && prep?.opcode === Opcode.FORNPREP;
    const pretested = loop.kind === "while";
    if ((numeric || generic || pretested) && follow !== undefined) {
      const base = prep?.a ?? Infinity;
      const captured = new Set(loop.blocks.flatMap(id => this.ir.cfg.blocks[id]!.instructions.flatMap(insn =>
        insn.capture?.type === CaptureType.REF && insn.capture.source < base ? [insn.capture.source] : [])));
      if (captured.size) {
        // Check side exits too: a CLOSE after a branch leaves the natural
        // loop region can still end the cell before the lexical follow.
        const visited = new Set<number>(), scan = [loop.header];
        let closesFrom = Infinity;
        while (scan.length) {
          const id = scan.pop()!;
          if (id === follow || visited.has(id)) continue;
          visited.add(id);
          const basic = this.ir.cfg.blocks[id]!;
          if (basic.unreachable) continue;
          for (const insn of basic.instructions) if (insn.opcode === Opcode.CLOSEUPVALS)
            closesFrom = Math.min(closesFrom, insn.a);
          scan.push(...basic.successors);
        }
        // A generic iterator can carry that same outer binding at its
        // latch even without a separate phi at the iterator's exhaustion.
        // The prep edge supplies the zero-trip value in that same slot.
        for (const boundary of generic ? new Set([follow, loop.latch]) :
            pretested ? new Set([follow, loop.header]) : [follow]) {
          for (const phi of this.ir.ssa.phis.get(boundary) ?? []) {
            if (!captured.has(phi.register) || phi.register >= closesFrom ||
                ((pretested || boundary !== follow) &&
                 !phi.operands.some(operand => !loop.blocks.includes(operand.pred)))) continue;
            const binding = this.env.get(phi.register);
            const name = this.phiNames.get(`phi:${boundary}:${phi.register}`);
            if (!name || binding?.name !== name || !binding.pinned || binding.alias ||
                !this.isDeclaredInScope(name)) continue;
            this.env.set(phi.register, { ...binding, forwardRef: true });
          }
        }
      }
    }
    this.pushScope();
    try {
      if (loop.kind === "numeric-for") {
        return [...declarations, this.emitNumericFor(loop, header, visited, numericInputs!)];
      }
      if (loop.kind === "generic-for") {
        return [...declarations, this.emitGenericFor(loop, header, visited, genericInputs!)];
      }
      if (loop.kind === "repeat") {
        return [...declarations, this.emitRepeat(loop, header, visited)];
      }
      const earlyRepeat=this.earlyReturnRepeatShape(loop);
      if(earlyRepeat){
        const {early,check,update}=earlyRepeat;
        const first=header.instructions.at(-1)!, final=check.instructions.at(-1)!;
        this.consumed.add(first.pc);
        const prefix=this.emitStraight(header);
        const returns=this.conditionFrom(first,header.fallthrough===early.id);
        this.emitted.add(early.id);
        this.consumed.add(final.pc);
        const testSetup=this.emitStraight(check);
        const finishes=this.conditionFrom(final,check.fallthrough===update.id);
        const finalWrite=this.emitStraight(update);
        this.emitted.add(loop.latch);
        return [...declarations,{kind:"while",test:lit(true),body:block([
          ...prefix,{kind:"if",test:returns,consequent:block([{kind:"return",values:[]}]),branches:[]},
          ...testSetup,{kind:"if",test:finishes,consequent:block([...finalWrite,{kind:"break"}]),branches:[]},
        ])}];
      }
      const last = header.instructions.at(-1);
      let test: Expression = lit(true);
      let bodyStart = loop.header;
      const headerSetup: Statement[] = [];
      const exitSetup: Statement[] = [];
      if (loop.kind !== "infinite" && last && isCompare(last.opcode) && header.successors.length === 2 &&
          header.successors.some(successor => !loop.blocks.includes(successor))) {
        // while: the header test jumps to the exit when true, so the loop test is its negation
        this.consumed.add(last.pc);
        const bodyCandidate = header.successors.find((id) => loop.blocks.includes(id) && id !== loop.header);
        if (bodyCandidate !== undefined) {
          bodyStart = bodyCandidate;
        }
        appendStatements(headerSetup, this.emitStraight(header));
        // Either edge can enter the body (e.g. while true / if not value
        // then break). Derive polarity from that edge, not bytecode layout.
        test = this.conditionFrom(last, bodyCandidate === header.fallthrough);
        const exit = header.successors.find(id => !loop.blocks.includes(id));
        const follow = this.loopFollow(loop);
        const scopedTail = exit !== undefined && exit === follow && !this.loopTails.has(loop)
          ? this.scopedCaptureExit(loop, header, exit) : undefined;
        if (scopedTail) {
          // The successful edge writes the still-open iteration cell. Emit
          // it alongside the header before leaving the lexical loop scope.
          const savedEnv = new Map(this.env);
          this.pushScope();
          try { appendStatements(exitSetup, this.emitStraight(scopedTail.tail)); }
          finally { this.popScope(); }
          this.env.clear();
          for (const [register, binding] of savedEnv) this.env.set(register, binding);
          this.scopedExitContinuations.set(loop, scopedTail.continuation);
        }
        if (!scopedTail && exit !== undefined && follow !== undefined && !this.loopTails.has(loop)) {
          const prefix = this.scopedCaptureExitPrefix(loop, header, exit, follow);
          if (prefix) {
            exitSetup.push(prefix);
            this.scopedExitContinuations.set(loop, follow);
          }
        }
        if (!this.scopedExitContinuations.has(loop) && !this.loopTails.has(loop) &&
            exit !== undefined && follow !== undefined && followPureJumps(this.ir.cfg, exit) !== follow) {
          // Inlined returns may join after a normal-exit fallback assignment.
          // Execute that region only when the entry test fails, not on break.
          this.declareJoinPhis(follow, declarations, 1);
          const savedEnv = new Map(this.env);
          appendStatements(exitSetup, this.emitRange(exit, follow, new Set(visited)));
          this.env.clear();
          for (const [register, binding] of savedEnv) this.env.set(register, binding);
        }
      }
      const body =
        loop.kind === "infinite"
          ? this.emitRange(loop.header, this.loopFollow(loop), new Set(visited))
          : this.emitLoopBody(loop, visited, bodyStart, bodyStart === loop.header ? undefined : loop.header);
      if (headerSetup.length > 0 || exitSetup.length > 0) {
        // These instructions belong to the header's backedge, not its preheader.
        // Materialized calls and register writes must run before EVERY test.
        return [...declarations, { kind: "while", test: lit(true), body: block([
          ...headerSetup,
          { kind: "if", test: { kind: "unary", op: "not", argument: test },
            consequent: block([...exitSetup, ...(endsControl(exitSetup) ? [] : [{ kind: "break" } as Statement])]), branches: [] },
          ...body,
        ]) }];
      }
      return [...declarations, { kind: "while", test, body: block(body) }];
    } finally {
      // Deferred register expressions cannot refer to locals whose loop
      // scope has ended. Keep only bindings owned by an enclosing scope.
      const leaving = this.scopeStack.at(-1)!;
      const hoists: Array<{ register: number; binding: Binding }> = [];
      for (const [register, binding] of this.env) {
        const free = analyzeBindings(block([{ kind: "expression-stmt", expression: binding.expression }])).globals;
        if (![...free].some(name => leaving.has(name))) continue;
        if (binding.pinned && binding.name && binding.name !== "_" && binding.expression.kind === "identifier" &&
            binding.expression.name === binding.name && this.liveAfterLoop(loop, register)) {
          hoists.push({ register, binding });
        }
        this.env.delete(register);
      }
      this.loopHoists.set(loop, hoists);
      this.popScope();
    }
  }

  private readonly scopedExitContinuations = new Map<NaturalLoop, number>();

  /** An inlined repeat-until call can leave an update on the successful
   * edge while the backedge closes its own cell. Do not hoist such a write
   * beyond that cell's lexical boundary. Accept only a single in-place
   * update on a private edge, followed immediately by the matching close. */
  private scopedCaptureExit(loop: NaturalLoop, header: BasicBlock, exit: number):
    {tail: BasicBlock; continuation: number} | undefined {
    if (loop.kind !== "while" || this.openPacks.size ||
        this.pendingStack.some(table => !table.flushed)) return undefined;
    const cfg = this.ir.cfg, members = new Set(loop.blocks);
    if (loop.blocks.some(id => cfg.blocks[id]!.successors.some(s =>
        !members.has(s) && (id !== header.id || s !== exit)))) return undefined;
    const tail = cfg.blocks[exit];
    if (!tail || tail.unreachable || tail.predecessors.length !== 1 || tail.predecessors[0] !== header.id ||
        tail.successors.length !== 1 || this.emitted.has(exit)) return undefined;
    const continuation = tail.successors[0]!;
    if (members.has(continuation) || continuation === exit) return undefined;
    const statements = tail.instructions.filter(i => i.opcode !== Opcode.NOP && i.opcode !== Opcode.JUMP);
    const update = statements[0];
    // The inlined until can also populate a dead boolean result after
    // its successful update; that constant load must not jump or escape.
    const result = statements[1];
    if (!update || statements.length > 2 || update.a !== update.b ||
        (result && (result.opcode !== Opcode.LOADB || result.c !== 0 || result.a === update.a)) ||
        ![Opcode.ADDK,Opcode.SUBK,Opcode.MULK,Opcode.DIVK,Opcode.IDIVK,Opcode.MODK,Opcode.POWK].includes(update.opcode))
      return undefined;
    const register = update.a, binding = this.env.get(register);
    if (!binding?.name || !binding.forwardRef || binding.alias ||
        !this.scopeStack.at(-1)!.has(binding.name) ||
        !header.instructions.some(i => i.capture?.type === CaptureType.REF && i.capture.source === register)) return undefined;
    const close = cfg.blocks[continuation]?.instructions.find(i => i.opcode !== Opcode.NOP);
    if (close?.opcode !== Opcode.CLOSEUPVALS || close.a > register ||
        loop.backEdges.some(({from}) => !cfg.blocks[from]?.instructions.some(i =>
          i.opcode === Opcode.CLOSEUPVALS && i.a <= register))) return undefined;
    this.liveness ??= computeLiveness(cfg);
    if (this.liveness.liveIn[continuation]?.has(register) ||
        (result && (this.liveness.liveIn[continuation]?.has(result.a) || this.env.get(result.a)?.forwardRef))) return undefined;
    return {tail, continuation};
  }

  /** A private plain-jump exit can put the final write and the matching
   * close at the start of a larger continuation block. Hoist only the
   * cell update into the terminating iteration, not any later effects. */
  private scopedCaptureExitPrefix(loop: NaturalLoop, header: BasicBlock, exit: number, follow: number): Statement | undefined {
    if (loop.kind !== "while" || this.openPacks.size || this.pendingStack.some(table => !table.flushed)) return;
    const cfg = this.ir.cfg, members = new Set(loop.blocks);
    if (members.has(follow) || loop.blocks.some(id => cfg.blocks[id]!.successors.some(to =>
      !members.has(to) && (id !== header.id || to !== exit)))) return;
    let previous = header.id, target = exit;
    const bridges = new Set<number>();
    for (;;) {
      if (bridges.size >= 6 || bridges.has(target) || members.has(target) || this.emitted.has(target)) return;
      const b = cfg.blocks[target];
      if (!b || b.unreachable || b.predecessors.length !== 1 || b.predecessors[0] !== previous) return;
      if (target === follow) break;
      if (b.successors.length !== 1 || !b.instructions.every(i => i.opcode === Opcode.NOP || i.opcode === Opcode.JUMP)) return;
      bridges.add(target);
      previous = target;
      target = b.successors[0]!;
    }
    const tail = cfg.blocks[follow]!;
    const ops = tail.instructions.filter(i => i.opcode !== Opcode.NOP);
    const immediate = ops[0]?.opcode === Opcode.ADDK;
    const constant = immediate ? undefined : ops[0];
    const add = ops[immediate ? 0 : 1];
    if (!add || this.consumed.has(add.pc) || add.a !== add.b ||
        (!immediate && (!constant || this.consumed.has(constant.pc) ||
          ![Opcode.LOADK, Opcode.LOADKX, Opcode.LOADN].includes(constant.opcode) ||
          add.opcode !== Opcode.ADD || add.c !== constant.a || add.a === constant.a))) return;
    const register = add.a, binding = this.env.get(register);
    if (!binding?.name || !binding.pinned || binding.alias || !binding.forwardRef ||
        !this.scopeStack.at(-1)!.has(binding.name) ||
        !header.instructions.some(i => i.capture?.type === CaptureType.REF && i.capture.source === register)) return;
    const afterAdd = immediate ? 1 : 2;
    const next = ops[afterAdd];
    const bool = next?.opcode === Opcode.LOADB || next?.opcode === Opcode.LOADK &&
      this.proto.constants[next.d]?.kind === "boolean" ? next : undefined;
    const closeAt = afterAdd + (bool ? 1 : 0), close = ops[closeAt];
    if (close?.opcode !== Opcode.CLOSEUPVALS || close.a !== register || this.consumed.has(close.pc) ||
        (bool && (bool.opcode === Opcode.LOADB && bool.c !== 0 || bool.a === constant?.a || bool.a === register || this.consumed.has(bool.pc))) ||
        loop.backEdges.some(({from}) => !cfg.blocks[from]?.instructions.some(i =>
          i.opcode === Opcode.CLOSEUPVALS && i.a === register))) return;
    for (const [slot, item] of this.env) {
      if (slot !== register && (slot >= register || slot === constant?.a || slot === bool?.a) && item.forwardRef) return;
    }
    // Require an actual unread kill in the same block, not approximated
    // liveness across a branch or an open CALL/vararg pack.
    const unreadKill = (slot: number): boolean => {
      for (const op of ops.slice(closeAt + 1)) {
        if (op.uses.includes(slot) || op.jumpTarget !== undefined ||
            op.call?.argumentCount === "multret" || op.opcode === Opcode.RETURN || op.opcode === Opcode.SETLIST && op.c === 0) return false;
        if (op.defs.includes(slot)) return true;
      }
      return false;
    };
    if (!unreadKill(register) ||
        (constant && !unreadKill(constant.a) && !this.unreadExitScratch(constant.a, tail, close.pc, constant.pc)) ||
        (bool && !unreadKill(bool.a))) return;
    const value = immediate ? this.constantExpr(add.c) : constant?.opcode === Opcode.LOADN ? lit(constant.d)
      : constant ? this.constantExpr(constant.constantIndex ?? constant.d) : undefined;
    // Finite values and signed infinities have an exact source spelling.
    // A NaN's payload and sign may be observable by an ADD metamethod.
    if (value?.kind !== "literal" || typeof value.value !== "number" || Number.isNaN(value.value)) return;
    for (const op of [...(constant ? [constant] : []), add, ...(bool ? [bool] : []), close]) this.consumed.add(op.pc);
    return {kind: "assign", targets:[ident(binding.name)],
      values:[{kind: "binary", op: "+", left: ident(binding.name), right: value}]};
  }

  /** A constant scratch can simply die rather than receive a convenient
   * overwrite. Follow each native path and reject a value consumed by an
   * explicit read, capture or unknown open span. This never moves a live
   * source binding or changes the captured cell itself. */
  private unreadExitScratch(register: number, start: BasicBlock, after: number, loadedAt: number): boolean {
    const cfg = this.ir.cfg;
    const home = cfg.blockOfPc.get(loadedAt);
    if (home === undefined || this.referenceCaptureCanReach(register, loadedAt) &&
        !this.noOpenCellsAtPrep(home, loadedAt, register)) return false;
    const pending = [{id: start.id, after}];
    const seen = new Set<string>();
    let fuel = 2400;
    while (pending.length) {
      const {id, after} = pending.pop()!;
      const key = `${id}:${after}`;
      if (seen.has(key)) continue;
      if (seen.size >= 96) return false;
      seen.add(key);
      const b = cfg.blocks[id]!;
      if (b.unreachable) continue;
      let killed = false;
      for (const op of b.instructions) {
        if (op.pc <= after) continue;
        if (--fuel < 0 || op.uses.includes(register) ||
            op.capture && op.capture.type !== CaptureType.UPVAL && op.capture.source === register) return false;
        const openBase = op.call?.argumentCount === "multret" ? op.a+1 :
          op.opcode === Opcode.RETURN && op.b === 0 ? op.a :
          op.opcode === Opcode.SETLIST && op.c === 0 ? op.b : undefined;
        if (openBase !== undefined && register >= openBase) {
          const top = (this.openTails ??= openTailsAt(this.proto.instructions)).get(op.pc);
          if (top === undefined || register < top) return false;
        }
        if (op.defs.includes(register) && op.call?.resultCount !== "multret" &&
            !(op.opcode === Opcode.GETVARARGS && op.b === 0)) { killed=true; break; }
      }
      if (!killed) pending.push(...b.successors.map(id=>({id,after:-1})));
    }
    return true;
  }

  private emitRepeat(loop: NaturalLoop, header: BasicBlock, visited: Set<number>): Statement {
    const testBlockId = loop.testBlock ?? loop.latch;
    const testBlock = this.ir.cfg.blocks[testBlockId]!;
    const last = testBlock.instructions.at(-1);
    // A compound until can short-circuit directly to the backedge without
    // evaluating its final test. Moving that test outside the body would
    // evaluate it on the bypass path too. Keep each original exit/continue
    // guard in the repeat body unless every backedge crosses the test.
    // Inlined returns can rejoin after a distinct normal-result tail. Keep
    // the until guards in their original alternatives too: only those
    // alternatives own the reaching values used by the final comparison.
    if (this.loopTails.has(loop) ||
        (loop.backEdges.some(({from}) => !this.ir.dominators.dominates(testBlockId, from)))) {
      return { kind: "repeat", body: block(this.emitRange(loop.header, this.loopFollow(loop), new Set(visited))), test: lit(false) };
    }
    if (last && isCompare(last.opcode)) {
      this.consumed.add(last.pc);
    }
    const separateTest = testBlockId !== loop.header && testBlockId !== loop.latch;
    const body = loop.header === loop.latch
      ? this.emitStraight(header)
      : this.emitRange(loop.header, separateTest ? testBlockId : this.loopFollow(loop), new Set(visited));
    // Reconstruct the condition's setup after all body alternatives rejoin.
    // A breaking arm never executes it; a continuing arm must use its own
    // reaching definitions, not the register environment saved before the
    // preceding if (which may contain a different value in the same slot).
    if (separateTest) appendStatements(body, this.emitStraight(testBlock));
    const test =
      last && isCompare(last.opcode)
        ? this.conditionFrom(last, testBlockId === loop.latch && testBlock.branch === loop.header)
        : lit(false);
    return { kind: "repeat", body: block(body), test };
  }

  /** Reuse a live pinned local in this register instead of minting a new phi name. */
  private existingPhiName(register: number): string | undefined {
    const binding = this.env.get(register);
    if (binding?.name && binding.pinned && !binding.alias && this.isDeclaredInScope(binding.name)) {
      return binding.name;
    }
    return undefined;
  }

  private bindPhi(register: number, name: string, preserveCell = true): void {
    const previous = this.env.get(register);
    // A phi merges values, not the lifetime of an open upvalue cell. Inlined
    // code can write that cell more than once before the final SSA definition
    // reaches the phi. Preserve its owner for those intermediate writes too.
    // A different name or a closed/reused register cannot inherit this marker.
    const forwardRef = preserveCell && previous?.name === name && !previous.alias && previous.forwardRef;
    this.env.set(register, {name, expression: ident(name), pinned: true, forwardRef});
  }

  private hoistLoopPhis(loop: NaturalLoop): Statement[] {
    const statements: Statement[] = [];
    const controlRegisters = new Set(this.ir.cfg.blocks[loop.latch]!.instructions
      .filter(insn => insn.opcode === Opcode.FORGLOOP || insn.opcode === Opcode.FORNLOOP)
      .flatMap(insn => insn.defs));
    const namesByRegister = new Map<number, string>();
    const follow = this.loopFollow(loop);
    // A body can overwrite a value before every read and still export it at
    // the exit. Such a register has an exit phi but no header/latch phi. Its
    // binding must already exist outside the loop, including the zero-trip
    // edge from the preheader.
    const boundaries = new Set([loop.header, loop.latch]);
    if (follow !== undefined) boundaries.add(follow);
    for (const blockId of boundaries) {
      for (const phi of this.ir.ssa.phis.get(blockId) ?? []) {
        const key = `phi:${blockId}:${phi.register}`;
        if (this.deadLoopPhis.has(key) || controlRegisters.has(phi.register)) {
          continue;
        }
        // This latch joins paths within one iteration. A closed cell whose
        // register is overwritten on re-entry must be declared by its body
        // definition, so closures from earlier iterations keep their own cell.
        if (blockId === loop.latch && blockId !== loop.header &&
            this.ir.cfg.blocks[blockId]!.instructions.some(insn => insn.opcode === Opcode.CLOSEUPVALS && insn.a <= phi.register) &&
            this.isDeadLoopPhi(loop, phi.register, false)) continue;
        const outer = this.phiNames.get(key), carried = namesByRegister.get(phi.register);
        if (blockId === follow && this.loopTails.has(loop) && outer && carried && outer !== carried &&
            this.isDeclaredInScope(outer) && !this.env.get(phi.register)?.forwardRef &&
            phi.operands.every(operand => !loop.blocks.includes(operand.pred))) {
          // A post-loop tail can reuse the iteration counter's physical
          // register for a distinct value. Keep the owner declared by the
          // enclosing conditional (also written on the other arm), not the
          // counter whose scope ends inside that conditional.
          this.loopPhiNames.set(`${blockId}:${phi.register}`, outer);
          this.declaredPhis.add(key);
          continue;
        }
        const name =
          namesByRegister.get(phi.register) ??
          this.loopPhiNames.get(`${blockId}:${phi.register}`) ??
          this.existingPhiName(phi.register) ??
          this.phiNameFor(key, phi.register, this.ir.cfg.blocks[blockId]!.startPc);
        namesByRegister.set(phi.register, name);
        this.loopPhiNames.set(`${blockId}:${phi.register}`, name);
        this.setPhiName(key, name);
        if (this.isDeclaredInScope(name)) {
          this.declaredPhis.add(key);
          this.bindPhi(phi.register, name);
          continue;
        }
        this.declaredPhis.add(key);
        // A latch phi may merge values defined during this iteration rather
        // than carry a value from entry. It still needs an outer declaration,
        // but evaluating a stale incoming register can access a dead scope.
        const carriesEntry = blockId !== follow || phi.operands.some(operand =>
          !loop.blocks.includes(operand.pred) && this.ir.dominators.dominates(operand.pred, loop.header));
        const incoming = !carriesEntry || this.isDeadLoopPhi(loop, phi.register, false)
          ? undefined : this.env.get(phi.register)?.expression;
        statements.push({ kind: "local", names: [name], values: incoming ? [incoming] : [] });
        this.declareInScope(name);
        this.bindPhi(phi.register, name);
      }
    }
    return statements;
  }

  /** Whether the loop redefines `register` before anything reads its incoming
   * value, making the phi's entry value dead. */
  private isDeadLoopPhi(loop: NaturalLoop, register: number, includeLatch = true): boolean {
    // An entry value is dead only if every reachable path overwrites it
    // before any read. Linear pc order misses conditional writes and values
    // consumed after a zero-iteration loop.
    const pending = includeLatch ? [loop.header, loop.latch] : [loop.header];
    // Even when every iteration kills the entry value, its final definition
    // needs an outer binding if the continuation reads it (including zero
    // iterations). Do not confuse a dead input with a dead lexical binding.
    const follow = this.loopFollow(loop);
    if (follow !== undefined) pending.push(follow);
    const visited = new Set<number>();
    while (pending.length) {
      const id = pending.pop()!;
      if (visited.has(id)) continue;
      visited.add(id);
      const basic = this.ir.cfg.blocks[id];
      if (!basic || basic.unreachable) continue;
      let killed = false;
      for (const insn of basic.instructions) {
        if (insn.uses.includes(register) && !isFakeUse(insn.opcode)) return false;
        if (insn.defs.includes(register)) { killed = true; break; }
      }
      if (!killed) pending.push(...basic.successors);
    }
    return true;
  }

  private emitLoopBody(loop: NaturalLoop, visited: Set<number>, start: number, skipHeader?: number): Statement[] {
    const inner = new Set(visited);
    if (skipHeader !== undefined) {
      inner.add(skipHeader);
    }
    const follow = this.loopFollow(loop);
    return this.emitRange(start, follow, inner);
  }

  /** A truth test whose jump target is its physical fallthrough performs
   * no observable work. It can still separate a FORNPREP from its body. */
  private numericPrepEntry(start:number):number {
    const cfg=this.ir.cfg, seen=new Set<number>();
    let id=start;
    while(seen.size<8&&!seen.has(id)){
      seen.add(id);
      id=followPureJumps(cfg,id);
      const b=cfg.blocks[id]!,last=b.instructions.at(-1);
      if(b.fallthrough===undefined||b.fallthrough!==b.branch||
        (last?.opcode!==Opcode.JUMPIF&&last?.opcode!==Opcode.JUMPIFNOT)||
        b.instructions.slice(0,-1).some(i=>i.opcode!==Opcode.NOP))break;
      const value=ssaUseAt(this.ir.ssa, id, last.pc, last.a);
      const kind=value===undefined?undefined:this.ir.ssa.values[value]?.op.kind;
      // An otherwise unused call or lookup could be deferred to this one
      // read. Skip only values already held in a join/parameter slot or inert.
      if(kind!=="phi"&&kind!=="parameter"&&kind!=="constant"&&kind!=="immediate"&&kind!=="undefined")break;
      id=b.fallthrough;
    }
    return id;
  }

  /** A join marker can coincide with a real loop-transfer instruction.
   * In a branch with its own continuation, falling through would execute
   * the other region instead of returning to the enclosing dispatcher. */
  private preparedDirectlyResumesOuter(prep: BasicBlock, inner: NaturalLoop, outer: NaturalLoop): boolean {
    if (inner.kind !== "numeric-for" || inner.backEdges.length !== 1 || outer.kind !== "infinite" ||
        this.loopTails.has(outer) || !outer.blocks.includes(prep.id) ||
        !inner.blocks.every(id => outer.blocks.includes(id))) return false;
    const cfg=this.ir.cfg, latch=cfg.blocks[inner.latch];
    const prepare=prep.instructions.at(-1), step=latch?.instructions.at(-1);
    if (prepare?.opcode!==Opcode.FORNPREP || step?.opcode!==Opcode.FORNLOOP || prepare.a!==step.a ||
        prep.branch===undefined || latch?.fallthrough===undefined) return false;
    const resumes = (id:number) => followPureJumps(cfg,id)===outer.header;
    if (!resumes(prep.branch) || !resumes(latch.fallthrough)) return false;
    const body=new Set(inner.blocks);
    // Only pure adapters may intervene; a post-loop callback, copy, or
    // other effect must still be emitted in its original arm.
    return inner.blocks.every(id=>cfg.blocks[id]!.successors.every(next=>body.has(next)||resumes(next)));
  }

  private preparedLoop(block: BasicBlock): NaturalLoop | undefined {
    const last = block.instructions.at(-1);
    if (last?.opcode === Opcode.FORNPREP && block.fallthrough !== undefined) {
      // An always-breaking body can itself be a pure jump. Its explicit
      // zero-or-one-iteration region takes precedence over adapter skipping.
      for (const header of [block.fallthrough, this.numericPrepEntry(block.fallthrough)]) {
        const loop = this.loopsByHeader.get(header)?.find(loop => loop.kind === "numeric-for" &&
          this.ir.cfg.blocks[loop.latch]?.instructions.at(-1)?.a === last.a);
        if (loop) return loop;
      }
    }
    if (last && isGenericPrep(last.opcode) && block.branch !== undefined) {
      // FORGPREP always transfers to the iterator step. The successful step
      // identifies the body, even when neither block is physically adjacent.
      const latch = this.ir.cfg.blocks[followPureJumps(this.ir.cfg, block.branch)];
      const step = latch?.instructions.at(-1);
      if (step?.opcode === Opcode.FORGLOOP && step.a === last.a && latch?.branch !== undefined) {
        for (const header of [latch.branch, latch.id]) {
          const loop = this.loopsByHeader.get(header)?.find(loop => loop.kind === "generic-for" && loop.latch === latch.id);
          if (loop) return loop;
        }
      }
    }
    return undefined;
  }

  /** Native optimization can leave a prep whose taken and skipped
   * edges each immediately return the same preexisting values. Keep the
   * input evaluation and numeric coercion, even though neither edge steps. */
  private emitReturningNumericPrep(header: BasicBlock): Statement[] | undefined {
    const prep = header.instructions.at(-1);
    if (prep?.opcode !== Opcode.FORNPREP || header.branch === undefined || header.fallthrough === undefined ||
        header.branch === header.fallthrough || this.openPacks.size ||
        this.pendingStack.some(t => !t.flushed)) return undefined;
    const lane = (id:number) => {
      const b = this.ir.cfg.blocks[id];
      if (!b || b.unreachable || b.successors.length || b.predecessors.length !== 1 ||
          b.predecessors[0] !== header.id || this.emitted.has(id)) return;
      const insns = b.instructions.filter(i => i.opcode !== Opcode.NOP);
      const last = insns.length === 1 ? insns[0] : undefined;
      if (last?.opcode === Opcode.RETURN && last.b > 0) return { block:b, last };
    };
    const taken=lane(header.fallthrough), skipped=lane(header.branch);
    if (!taken || !skipped || taken.last.b !== skipped.last.b || taken.last.a !== skipped.last.a) return undefined;
    const slots=[prep.a,prep.a+1,prep.a+2];
    if (taken.last.uses.some(r => slots.includes(r)) ||
        !this.noOpenCellsAtPrep(header.id,prep.pc,prep.a)) return undefined;
    // Source for evaluates its three inputs in source order. For this
    // proof at least two inputs in the same block are inert literal loads,
    // so there is at most one evaluation with observable order.
    const setup = header.instructions.slice(0,-1).reverse();
    if (setup.some(i => i.call?.resultCount === "multret" ||
        (i.opcode === Opcode.GETVARARGS && i.b === 0))) return undefined;
    const ints = slots.filter(r => setup.find(i => i.defs.includes(r))?.opcode === Opcode.LOADN);
    if (ints.length < 2) return undefined;
    const statements=this.emitStraight(header);
    const start=this.readRegister(prep.a+2,prep), limit=this.readRegister(prep.a,prep),
      stride=this.readRegister(prep.a+1,prep);
    const name=this.allocator.reserve("index");
    statements.push({kind:"numeric-for",name,start,stop:limit,
      step:isLiteralOne(stride)?undefined:stride,body:block(this.emitStraight(taken.block))});
    appendStatements(statements, this.emitStraight(skipped.block));
    return statements;
  }

  /** Some permuted chunks retain a numeric prep and its close-only body
   * but the step is gone. Keep the VM's numeric coercion and continue at
   * the real common successor only when the close affects no open cell. */
  private emitCloseOnlyNumericPrep(header: BasicBlock): {statements: Statement[]; follow: number} | undefined {
    const prep=header.instructions.at(-1), follow=header.branch;
    if (prep?.opcode!==Opcode.FORNPREP || follow===undefined || header.fallthrough===undefined ||
        header.fallthrough===follow || this.proto.locals.length || this.proto.feedback.length ||
        this.openPacks.size || this.pendingStack.some(t=>!t.flushed)) return undefined;
    const arm=this.ir.cfg.blocks[header.fallthrough]!, next=this.ir.cfg.blocks[follow]!;
    if (arm.unreachable || next.unreachable || arm.predecessors.length!==1 || arm.predecessors[0]!==header.id ||
        arm.successors.length!==1 || arm.successors[0]!==follow ||
        arm.instructions.some(i=>i.opcode!==Opcode.CLOSEUPVALS && i.opcode!==Opcode.NOP && i.opcode!==Opcode.JUMP)) return undefined;
    const close = arm.instructions.find(i=>i.opcode===Opcode.CLOSEUPVALS);
    if (!close || arm.instructions.filter(i=>i.opcode===Opcode.CLOSEUPVALS).length !== 1) return undefined;
    // The slow path can rewrite all three VM slots, before either edge.
    // Require a direct, unconditional overwrite of each before any use.
    const slots=new Set([prep.a,prep.a+1,prep.a+2]);
    for (const i of next.instructions.slice(0,10)) {
      if (i.uses.some(r=>slots.has(r)) ||
          (i.capture && i.capture.type!==CaptureType.UPVAL && slots.has(i.capture.source)) ||
          i.call || i.jumpTarget!==undefined || i.opcode===Opcode.RETURN || i.opcode===Opcode.NATIVECALL) break;
      for (const r of i.defs) slots.delete(r);
      if (!slots.size) break;
    }
    if (slots.size) return undefined;
    const cutoff=Math.min(prep.a,close.a);
    if (!this.noOpenCellsAtPrep(header.id,prep.pc,cutoff)) return undefined;
    const statements=this.emitStraight(header);
    const start=this.readRegister(prep.a+2,prep), limit=this.readRegister(prep.a,prep), stride=this.readRegister(prep.a+1,prep);
    const name=this.allocator.reserve("index");
    statements.push({kind:"numeric-for", name, start, stop:limit, step:isLiteralOne(stride)?undefined:stride,
      body:block([{kind:"break"}])});
    this.emitted.add(arm.id);
    for (const r of [prep.a,prep.a+1,prep.a+2]) this.env.delete(r);
    return {statements,follow};
  }

  /** A prep with only one acyclic trip still tests and converts its input
   * in the VM. Recover the actual body, including each branch effect. */
  private emitStepLessNumericBody(header:BasicBlock, visited:Set<number>): {statements:Statement[];follow:number}|undefined {
    const prep=header.instructions.at(-1), arm=header.fallthrough, follow=header.branch;
    if (prep?.opcode!==Opcode.FORNPREP || arm===undefined || follow===undefined || arm===follow ||
        this.proto.feedback.length || this.openPacks.size ||
        this.pendingStack.some(t=>!t.flushed)) return undefined;
    const cfg=this.ir.cfg;
    if (cfg.blocks[arm]?.predecessors.length!==1 || cfg.blocks[arm]?.predecessors[0]!==header.id) return undefined;
    if (this.proto.locals.length && !this.nativeTerminalNumericPacket(prep,cfg.blocks[arm]!,cfg.blocks[follow]!)) return undefined;
    const controls=new Set([prep.a,prep.a+1,prep.a+2]), writes=new Set<number>();
    const active=new Set<number>(), checked=new Set<number>();
    let budget=100, reachesFollow=false;
    const walk=(id:number):boolean=>{
      if (id===follow) { reachesFollow=true; return true; }
      if (visited.has(id) || active.has(id) || checked.size+active.size>=8) return false;
      if (checked.has(id)) return true;
      const b=cfg.blocks[id];
      if (!b || b.unreachable || !this.ir.dominators.dominates(arm,id)) return false;
      const last=b.instructions.at(-1);
      const returns=b.successors.length===0&&last?.opcode===Opcode.RETURN&&last.b>0;
      if (!b.successors.length&&!returns) return false;
      active.add(id);
      for (const i of b.instructions) {
        if (--budget<0 || i.uses.some(r=>controls.has(r)) || i.defs.some(r=>controls.has(r)) ||
            i.opcode===Opcode.JUMPBACK || i.opcode===Opcode.JUMPX || i.opcode===Opcode.CLOSEUPVALS ||
            i.opcode===Opcode.FORNLOOP || i.opcode===Opcode.FORNPREP ||
            i.opcode===Opcode.FORGLOOP || isGenericPrep(i.opcode) || (i.opcode===Opcode.RETURN && (!returns || i!==last)) ||
            i.opcode===Opcode.NATIVECALL || i.opcode===Opcode.CAPTURE ||
            (i.call?.argumentCount==="multret" && i.a+1<=prep.a+2) ||
            i.call?.resultCount==="multret" ||
            (i.opcode===Opcode.SETLIST && i.c===0 && i.b<=prep.a+2) ||
            (i.opcode===Opcode.GETVARARGS && i.b===0)) return false;
        for (const r of i.defs) writes.add(r);
      }
      if (!b.successors.every(walk)) return false;
      active.delete(id);
      checked.add(id);
      return true;
    };
    if(!walk(arm) || !this.noOpenCellsAtPrep(header.id,prep.pc,Math.min(prep.a,...writes))) return undefined;
    this.liveness??=computeLiveness(cfg);
    if([...this.liveness.liveIn[follow]??[]].some(r=>controls.has(r)||(reachesFollow&&writes.has(r)))) return undefined;
    const statements=this.emitStraight(header);
    const start=this.readRegister(prep.a+2,prep), limit=this.readRegister(prep.a,prep), stride=this.readRegister(prep.a+1,prep);
    const name=this.allocator.reserve("index");
    const saved=new Map(this.env);
    this.pushScope();
    let body:Statement[];
    try {body=this.emitRange(arm,follow,new Set(visited));} finally {this.popScope();}
    this.env.clear();
    for (const [register, value] of saved) this.env.set(register, value);
    for(const r of controls) this.env.delete(r);
    if(reachesFollow && body.at(-1)?.kind!=="return")body.push({kind:"break"});
    statements.push({kind:"numeric-for",name,start,stop:limit,step:isLiteralOne(stride)?undefined:stride,body:block(body)});
    return {statements,follow};
  }

  /** Debug-labelled native loops can have a compiler-emitted but
   * unreachable FORNLOOP after the body's terminal return. Authenticate
   * that packet before allowing the single-trip body recovery. */
  private nativeTerminalNumericPacket(prep: DecodedInstruction, arm: BasicBlock, follow: BasicBlock): boolean {
    const raw=normalizationSource(this.proto), tail=arm.instructions.at(-1);
    if (arm.successors.length || tail?.opcode!==Opcode.RETURN || !tail.b ||
        !arm.instructions.length || !follow.instructions.length) return false;
    const origin=(i:DecodedInstruction)=>i.originalPc??i.pc;
    const prepPc=origin(prep), bodyPc=origin(arm.instructions[0]!), returnPc=origin(tail);
    const realPrep=raw.instructions[firstInstructionAtOrAfter(raw.instructions,prepPc)];
    const end=firstInstructionAtOrAfter(raw.instructions,returnPc), ret=raw.instructions[end], step=raw.instructions[end+1];
    if(realPrep?.pc!==prepPc || realPrep.opcode!==Opcode.FORNPREP || realPrep.a!==prep.a ||
       realPrep.pc+realPrep.width!==bodyPc || realPrep.jumpTarget!==origin(follow.instructions[0]!) ||
       ret?.pc!==returnPc || ret.opcode!==Opcode.RETURN || ret.a!==tail.a || ret.b!==tail.b ||
       step?.opcode!==Opcode.FORNLOOP || step.a!==prep.a || step.jumpTarget!==bodyPc ||
       step.pc!==returnPc+ret.width)return false;
    const locals=raw.locals.filter(l=>l.register===prep.a+2&&l.startPc<step.pc&&l.endPc>bodyPc);
    return locals.length===1&&locals[0]!.startPc===bodyPc&&locals[0]!.endPc===step.pc;
  }

  private noOpenCellsAtPrep(home: number, pc: number, cutoff: number, exact = false): boolean {
    const cfg=this.ir.cfg, todo=[{id:home,end:pc,closed:Infinity}], seen=new Set<string>();
    let budget=1400;
    while (todo.length) {
      const state=todo.pop()!;
      const {id,end}=state;
      let closed=state.closed;
      // Carry the lowest intervening close threshold along this path.
      // Captures above that threshold have already ended.
      const key=id+":"+end+":"+closed;
      if (seen.has(key)) continue;
      if (seen.size>=120) return false;
      seen.add(key);
      const b=cfg.blocks[id]!;
      if (b.unreachable) continue;
      for (let n=b.instructions.length-1;n>=0;n--) {
        const i=b.instructions[n]!;
        if (i.pc>=end) continue;
        if (--budget<0) return false;
        if (i.opcode===Opcode.CLOSEUPVALS) closed=Math.min(closed,i.a);
        if (closed<=cutoff) break;
        if (i.capture?.type===CaptureType.REF && (exact ? i.capture.source===cutoff : i.capture.source>=cutoff) && i.capture.source<closed) return false;
      }
      if (closed>cutoff) for (const id of b.predecessors) todo.push({id,end:Infinity,closed});
    }
    return true;
  }

  private numericForPrep(loop: NaturalLoop): DecodedInstruction | undefined {
    for (const block of this.ir.cfg.blocks) {
      const last = block.instructions.at(-1);
      if (last?.opcode === Opcode.FORNPREP && block.fallthrough !== undefined &&
          (block.fallthrough === loop.header || this.numericPrepEntry(block.fallthrough) === loop.header) &&
          this.ir.cfg.blocks[loop.latch]?.instructions.at(-1)?.a === last.a) {
        return last;
      }
    }
    return undefined;
  }

  /** Whether `register` is a result (or the self copy) of the call expression
   * in slot `base` of a generic-for. */
  private callDefinedSlot(base: number, register: number, prep: DecodedInstruction | undefined): boolean {
    if (!prep) return false;
    const home = this.ir.cfg.blockOfPc.get(prep.pc);
    if (home === undefined) return false;
    const callee = ssaUseAt(this.ir.ssa, home, prep.pc, base);
    const slot = ssaUseAt(this.ir.ssa, home, prep.pc, register);
    if (callee === undefined || slot === undefined) return false;
    const producer = this.ir.ssa.values[callee]?.instruction;
    return producer !== undefined && producer === this.ir.ssa.values[slot]?.instruction &&
      (producer.opcode === Opcode.CALL || producer.opcode === Opcode.CALLFB) &&
      producer.a === base && producer.defs.includes(register);
  }

  private genericForPrep(loop: NaturalLoop): DecodedInstruction | undefined {
    for (const block of this.ir.cfg.blocks) {
      for (const insn of block.instructions) {
        if (
          insn.opcode === Opcode.FORGPREP ||
          insn.opcode === Opcode.FORGPREP_INEXT ||
          insn.opcode === Opcode.FORGPREP_NEXT
        ) {
          const target = insn.jumpTarget;
          if (target === undefined) {
            continue;
          }
          const targetBlock = this.ir.cfg.blockOfPc.get(target);
          if (targetBlock === loop.header || targetBlock === loop.latch) {
            return insn;
          }
        }
      }
    }
    return undefined;
  }

  private numericInputs(loop: NaturalLoop): NumericInputs {
    const prep = this.numericForPrep(loop) ?? this.ir.cfg.blocks[loop.header]!.instructions[0];
    const base = prep?.a ?? 0;
    return { prep, start: this.readRegister(base + 2, prep), stop: this.readRegister(base, prep),
      step: this.readRegister(base + 1, prep) };
  }

  private emitNumericFor(loop: NaturalLoop, header: BasicBlock, visited: Set<number>, inputs: NumericInputs): Statement {
    const { prep, start, stop, step: stepExpr } = inputs;
    const base = prep?.a ?? 0;
    const latch = this.ir.cfg.blocks[loop.latch]?.instructions.find(i=>i.opcode===Opcode.FORNLOOP&&i.a===base);
    const label = nativeNumericInductionName(this.proto,prep,latch);
    const name = this.bindLocal(base + 2, prep?.pc ?? header.startPc, "index",label);
    const step = isLiteralOne(stepExpr) ? undefined : stepExpr;
    const follow = this.loopFollow(loop);
    const body = this.emitRange(loop.header, follow, new Set(visited));
    // The for-loop registers are dead once the loop ends; drop the bindings so
    // a later reuse of the same register starts with a fresh name.
    this.env.delete(base);
    this.env.delete(base + 1);
    this.env.delete(base + 2);
    return { kind: "numeric-for", name, start, stop, step, body: block(body),
      ...(label ? {nativeIteratorName: label} : {}) };
  }

  private genericInputs(loop: NaturalLoop): GenericInputs {
    const header = this.ir.cfg.blocks[loop.header]!;
    const latch = this.ir.cfg.blocks[loop.latch]!;
    const loopInsn =
      latch.instructions.find((insn) => insn.opcode === Opcode.FORGLOOP) ??
      header.instructions.find((insn) => insn.opcode === Opcode.FORGLOOP) ??
      header.instructions.at(-1);
    const prep = this.genericForPrep(loop);
    const base = loopInsn?.a ?? 0;
    let iterators: Expression[];
    {
      const slots = [base, base + 1, base + 2];
      iterators = slots.map((register) => this.readRegister(register, prep));
      const first = iterators[0];
      // Only a proven whole-triple producer can supply the state/control as
      // trailing results. A scalar call followed by nil slots must stay scalar.
      if ((first?.kind === "call" || first?.kind === "method-call") &&
          this.callDefinedSlot(base, base + 1, prep) && this.callDefinedSlot(base, base + 2, prep)) {
        const home = prep && this.ir.cfg.blocks[this.ir.cfg.blockOfPc.get(prep.pc) ?? -1];
        const factory = first.kind === "call" && home && prep && loopInsn
          ? coincidentTableIteratorFactory(this.module, this.proto, home, prep, loopInsn, first) : undefined;
        iterators = [factory && first.kind === "call" ? { ...first, callee: ident(factory) } : first];
      } else {
        // The compiler supplies nil state/control for a scalar iterator.
        // Removing those slots exposes a new filling tail, so preserve its
        // original one-result adjustment even when it is itself a call.
        while (iterators.length > 1 && this.env.get(slots[iterators.length - 1]!)?.nilLiteral) {
          iterators.pop();
        }
        iterators[iterators.length - 1] = singleValue(iterators[iterators.length - 1]!);
      }
    }
    return {prep,step: loopInsn, iterators};
  }

  private emitGenericFor(loop: NaturalLoop, header: BasicBlock, visited: Set<number>, inputs: GenericInputs): Statement {
    const {prep,step: loopInsn, iterators} = inputs;
    const base = loopInsn?.a ?? 0;
    const count = loopInsn?.aux !== undefined ? loopInsn.aux & 0xff : 2;
    const names: string[] = [];
    const usedRegisters = this.registersReadInLoopRegion(loop);
    const labels = nativeGenericIterationNames(this.proto,prep,loopInsn);
    const namesWholeTuple = labels?.size === count && new Set(labels.values()).size === count;
    for (let i = 0; i < count; i++) {
      const register = base + 3 + i;
      if (!usedRegisters.has(register) && !namesWholeTuple) {
        // An unused iterator result may be printed as `_`, but `_` is
        // still a Luau binding. Do not capture an existing local, global,
        // or upvalue with that spelling inside the loop body.
        const discard = this.allocator.isUsed("_") ? this.allocator.reserve("_") : "_";
        this.env.set(register, { name: discard, expression: ident(discard), pinned: true });
        names.push(discard);
        continue;
      }
      names.push(this.bindLocal(register, loopInsn?.pc ?? header.startPc, i === 0 ? "key" : "value",labels?.get(register)));
    }
    const follow = this.loopFollow(loop);
    const body: Statement[] = this.terminalGenericFollow(loop) !== undefined
      ? [{ kind: "break" }]
      : this.emitRange(loop.header, follow, new Set(visited));
    // The for-loop registers are dead once the loop ends; drop the bindings so
    // a later reuse of the same register starts with a fresh name.
    for (let i = 0; i < count; i++) {
      this.env.delete(base + 3 + i);
    }
    return { kind: "generic-for", names, iterators, body: block(body), ...(labels
      ? {nativeIteratorNames: names.map((_,i)=>labels.get(base+3+i))} : {}) };
  }

  private readonly completingNestedLoops = new Map<NaturalLoop, number | undefined>();

  /** The function-return edge is not a repeat's normal exit. If exactly
   * one edge remains inside an enclosing iterator and advances its latch,
   * that edge completes the inner loop; keep each true return in its arm. */
  private completingNestedLoopFollow(loop: NaturalLoop): number | undefined {
    if (this.completingNestedLoops.has(loop)) return this.completingNestedLoops.get(loop);
    this.completingNestedLoops.set(loop, undefined);
    if (loop.kind !== "while" && loop.kind !== "repeat") return;
    const cfg = this.ir.cfg;
    const terminal = (id: number): boolean => {
      const b = cfg.blocks[id];
      const last = b?.instructions.at(-1);
      return !!b && !b.unreachable && !b.successors.length && last?.opcode === Opcode.RETURN && last.b === 1 &&
        b.instructions.slice(0,-1).every(i => i.opcode === Opcode.CLOSEUPVALS || i.opcode === Opcode.NOP);
    };
    const plain = (id: number): number => {
      const seen = new Set<number>();
      while (!seen.has(id) && seen.size<8) {
        seen.add(id);
        const b = cfg.blocks[id];
        if (!b || b.successors.length!==1 || !b.instructions.every(i =>
          i.opcode===Opcode.NOP || i.opcode===Opcode.JUMP)) return id;
        id=b.successors[0]!;
      }
      return -1;
    };
    const reported = this.ir.structure.loopFollowByLoop.get(loop);
    if (reported === undefined || !terminal(plain(reported))) return;
    const inner = new Set(loop.blocks);
    const parents = this.ir.loops.filter(x =>
      (x.kind === "numeric-for" || x.kind === "generic-for") &&
      x.blocks.length > inner.size && loop.blocks.every(id => x.blocks.includes(id)))
      .sort((a,b) => a.blocks.length - b.blocks.length);
    const parent = parents[0];
    if (!parent || parents[1]?.blocks.length === parent.blocks.length) return;
    const outer = new Set(parent.blocks);
    const exits = new Set(loop.blocks.flatMap(id => cfg.blocks[id]!.successors
      .filter(to => !inner.has(to)).map(plain)));
    const continuing = [...exits].filter(id => !terminal(id));
    if (exits.size < 2 || !exits.has(plain(reported)) || continuing.length !== 1) return;
    const [follow] = continuing;
    if (follow === undefined || !outer.has(follow) || inner.has(follow) || follow === parent.header) return;
    const seen = new Set<number>(), pending = [follow];
    while (pending.length && seen.size < 64) {
      const id = pending.pop()!;
      if (id === parent.latch) {
        this.completingNestedLoops.set(loop, follow);
        return follow;
      }
      if (seen.has(id) || !outer.has(id) || inner.has(id) || id === parent.header) continue;
      seen.add(id);
      pending.push(...cfg.blocks[id]!.successors);
    }
  }

  private loopFollow(loop: NaturalLoop): number | undefined {
    const capturedRepeat=this.earlyReturnRepeatShape(loop);
    if(capturedRepeat)return capturedRepeat.follow;
    const terminal = this.terminalGenericFollow(loop);
    if (terminal !== undefined) return terminal;
    const completingNested = this.completingNestedLoopFollow(loop);
    if (completingNested !== undefined) return completingNested;
    const structured = this.ir.structure.loopFollowByLoop.get(loop);
    if (structured !== undefined) {
      return structured;
    }
    const header = this.ir.cfg.blocks[loop.header];
    if (header) {
      const ipdom = this.ir.postDominators.ipdom[loop.header];
      if (ipdom !== undefined && ipdom >= 0 && ipdom < this.ir.cfg.blocks.length && !loop.blocks.includes(ipdom) && ipdom !== loop.header) {
        return ipdom;
      }
    }
    const outside: number[] = [];
    for (const id of loop.blocks) {
      for (const succ of this.ir.cfg.blocks[id]?.successors ?? []) {
        if (!loop.blocks.includes(succ)) {
          outside.push(succ);
        }
      }
    }
    return outside.sort((a, b) => a - b)[0];
  }

  /** An empty always-breaking generic body shares its entry with exhaustion.
   * The shared successor is the continuation itself, not the end of whatever
   * branch happens to begin there. The iterator must still run once. */
  private terminalGenericFollow(loop: NaturalLoop): number | undefined {
    if (loop.kind !== "generic-for") return undefined;
    const latch = this.ir.cfg.blocks[loop.latch];
    if (latch?.branch === undefined || latch.fallthrough === undefined) return undefined;
    const body = followPureJumps(this.ir.cfg, latch.branch);
    const exhausted = followPureJumps(this.ir.cfg, latch.fallthrough);
    if (body === latch.id) return undefined;
    if (body === exhausted) return body;
    // A terminal iterator nested in another loop can exhaust through a
    // polling stub before resuming the same surrounding test as its break.
    // Recognize that source boundary without rewriting the polling opcode.
    const adapter = this.ir.cfg.blocks[exhausted]!;
    return adapter.successors.length === 1 &&
      adapter.instructions.at(-1)?.opcode === Opcode.JUMPBACK &&
      adapter.instructions.slice(0, -1).every(i => i.opcode === Opcode.NOP) &&
      followPureJumps(this.ir.cfg, adapter.successors[0]!) === body ? body : undefined;
  }

  private currentLoop(): NaturalLoop | undefined {
    return this.emittingLoops.at(-1);
  }

  private innermostLoopContaining(blockId: number): NaturalLoop | undefined {
    return this.ir.loops
      .filter((loop) => loop.blocks.includes(blockId))
      .sort((left, right) => left.blocks.length - right.blocks.length)[0];
  }

  private isPureLoopLatch(blockId: number, loop: NaturalLoop): boolean {
    if (blockId !== loop.latch) {
      return false;
    }
    const instructions = this.ir.cfg.blocks[blockId]?.instructions ?? [];
    return instructions.every((insn) => isControlOnly(insn.opcode));
  }

  /** A path outside a natural loop may still re-enter its test. This
   * bounded case is a shared scalar assignment, not a break or a new arm. */
  private sharedWhileTestMove(start: number, loop: NaturalLoop): DecodedInstruction | undefined {
    if (loop.kind !== "while" || loop.blocks.includes(start) || this.proto.locals.length ||
        this.loopTails.has(loop) || this.openPacks.size ||
        this.pendingStack.some(table => !table.flushed)) return undefined;
    const test = this.ir.cfg.blocks[loop.header]?.instructions.at(-1);
    if (!test || (test.opcode !== Opcode.JUMPIF && test.opcode !== Opcode.JUMPIFNOT)) return undefined;
    const seen = new Set<number>();
    let current = start, move: DecodedInstruction | undefined;
    while (current !== loop.header) {
      if (seen.has(current) || seen.size === 4 || loop.blocks.includes(current)) return undefined;
      seen.add(current);
      const block = this.ir.cfg.blocks[current];
      if (!block || block.unreachable || block.successors.length !== 1) return undefined;
      for (const insn of block.instructions) {
        if (insn.opcode === Opcode.JUMP || insn.opcode === Opcode.NOP) continue;
        if (move || insn.opcode !== Opcode.MOVE || insn.a !== test.a || insn.a === insn.b) return undefined;
        move = insn;
      }
      current = block.successors[0]!;
    }
    return move;
  }

  // ------------------------------------------------------------- if handling

  private tryIf(
    basic: BasicBlock,
    stop: number | undefined,
    visited: Set<number>,
  ): { statements: Statement[]; follow: number | undefined; followIsJoin?: boolean } | undefined {
    const last = basic.instructions.at(-1);
    if (!last || this.consumed.has(last.pc) || !isCompare(last.opcode)) {
      return undefined;
    }
    const thenId = basic.fallthrough;
    const elseId = basic.branch;
    if (thenId === undefined || elseId === undefined) {
      return undefined;
    }
    if (thenId === elseId) {
      // Both outcomes continue at one block, but evaluating the condition
      // still observes calls, metamethods and errors. Its operands can be
      // deferred expressions whose only bytecode use is this comparison.
      this.consumed.add(last.pc);
      const statements = this.emitStraight(basic);
      const name = this.allocator.reserve("_");
      this.declareInScope(name);
      statements.push({kind: "local", names: [name], values: [this.conditionFrom(last, true)]});
      return {statements, follow: thenId};
    }
    if (basic.successors.length !== 2) return undefined;
    const activeLoop = this.currentLoop();

    // Boolean assignment pattern: `r = <comparison>` compiled through a
    // JUMP + two LOADB blocks (`r = true/false` on each side).
    const booleanAssign = this.tryBooleanAssign(basic, thenId, elseId, last);
    if (booleanAssign) {
      return booleanAssign;
    }

    if (activeLoop) {
      const thenLatch = this.isPureLoopLatch(thenId, activeLoop);
      const elseLatch = this.isPureLoopLatch(elseId, activeLoop);
      const terminalAlternative = (thenLatch || elseLatch) && !this.loopTails.has(activeLoop) &&
        this.openPacks.size === 0 && !this.pendingStack.some(pending => !pending.flushed) &&
        this.isTerminalLoopArm(thenLatch ? elseId : thenId, activeLoop, this.loopFollow(activeLoop));
      if ((thenLatch || elseLatch) && !terminalAlternative) {
        this.consumed.add(last.pc);
        const statements = this.emitStraight(basic);
        const other = thenLatch ? elseId : thenId;
        const routed = this.loopExit(other);
        const exits = routed !== undefined || other === this.loopFollow(activeLoop);
        statements.push({
          kind: "if",
          test: this.conditionFrom(last, exits ? !thenLatch : thenLatch),
          consequent: block(routed ?? [{ kind: exits ? "break" : "continue" }]),
          branches: [],
        });
        return { statements, follow: exits ? (thenLatch ? thenId : elseId) : other };
      }
      if (elseId === activeLoop.header) {
        const move = this.sharedWhileTestMove(thenId, activeLoop);
        const target = move && this.env.get(move.a), source = move && this.env.get(move.b);
        const setup = basic.instructions.slice(0, -1);
        const reset = move && setup.filter(insn => insn.defs.includes(move.a)).at(-1);
        const resetConstant = reset?.opcode === Opcode.LOADK ? this.proto.constants[reset.d] : undefined;
        const resetsToFalse = reset && ((reset.opcode === Opcode.LOADB && reset.b === 0 && reset.c === 0) ||
          (resetConstant?.kind === "boolean" && resetConstant.value === false));
        const privateSlot = (binding: Binding | undefined) => binding?.pinned && binding.name &&
          !binding.alias && !binding.forwardRef && this.isDeclaredInScope(binding.name);
        const mayCarry = move && last.opcode === Opcode.JUMPIFNOTLT && last.a === move.b && resetsToFalse &&
          setup.every(insn => insn.opcode === Opcode.LOADB || insn.opcode === Opcode.LOADN ||
            insn.opcode === Opcode.LOADK || insn.opcode === Opcode.ADDK || insn.opcode === Opcode.ADD) &&
          privateSlot(target) && privateSlot(source);
        this.consumed.add(last.pc);
        const statements = this.emitStraight(basic);
        if (move && mayCarry && target?.name && source?.name &&
            this.env.get(move.a)?.name === target.name && privateSlot(this.env.get(move.a)) &&
            this.env.get(move.b)?.name === source.name && privateSlot(this.env.get(move.b)) &&
            ![...this.env].some(([register, bind]) => register !== move.a &&
              analyzeBindings(block([{kind: "return", values: [bind.expression]}])).globals.has(target.name!))) {
          return { statements: [...statements,
            {kind: "if", test: this.conditionFrom(last, true), branches: [],
              consequent: block([{kind: "assign", targets: [ident(target.name)], values: [ident(source.name)]}])},
          ], follow: undefined };
        }
        statements.push({
          kind: "if",
          test: this.conditionFrom(last, false),
          consequent: block([{ kind: "continue" }]),
          branches: [],
        });
        return { statements, follow: thenId };
      }
      const thenInside = activeLoop.blocks.includes(thenId);
      const elseInside = activeLoop.blocks.includes(elseId);
      if (thenInside !== elseInside) {
        // One arm leaves the loop we are emitting. The follow may be a RETURN
        // (zero successors); that is still `break`, not a wrapping if.
        const outsideId = thenInside ? elseId : thenId;
        const outsideBlock = this.ir.cfg.blocks[outsideId];
        const follow = this.loopFollow(activeLoop);
        const routed = this.loopExit(outsideId);
        const exitsLoop = routed !== undefined || (!this.loopTails.has(activeLoop) && (
          outsideId === follow ||
          (outsideBlock !== undefined &&
            outsideBlock.instructions.every((insn) => isControlOnly(insn.opcode)) &&
            outsideBlock.successors.length > 0 &&
            outsideBlock.successors.every((id) => !activeLoop.blocks.includes(id)) &&
            // An adapter can lead to work before the shared follow or a
            // terminal return. Neither belongs to an immediate break.
            !this.hasExternalExitWork(outsideId, activeLoop))));
        if (exitsLoop) {
          const jumpExits = thenInside;
          this.consumed.add(last.pc);
          const statements = this.emitStraight(basic);
          statements.push({
            kind: "if",
            test: this.conditionFrom(last, !jumpExits),
            consequent: block(routed ?? [{ kind: "break" }]),
            branches: [],
          });
          return { statements, follow: thenInside ? thenId : elseId };
        }
        if (!this.loopTails.has(activeLoop) && this.openPacks.size === 0 &&
            !this.pendingStack.some(pending => !pending.flushed) &&
            this.hasExternalExitWork(outsideId, activeLoop)) {
          // Natural loops exclude a linear arm that does work and then exits.
          // It cannot join the continuing arm in this iteration. Keep it as
          // a guard so that the continuation owns its reaching definitions
          // and scope (in particular callee/argument setup for repeat..until).
          // A generic diamond would restore the split's register environment
          // after both arms, even though only the inside arm reaches the test.
          this.consumed.add(last.pc);
          const statements = this.emitStraight(basic);
          const test = this.conditionFrom(last, !thenInside);
          const savedEnv = new Map(this.env), savedOpen = new Set(this.openPacks);
          const savedConsumed = new Set(this.consumed), savedEmitted = new Set(this.emitted);
          const savedPending = [...this.pendingStack], savedPendingState = this.snapshotPendings();
          const savedPhis = new Map(this.phiNames), savedDeclared = new Set(this.declaredPhis);
          this.pushScope();
          const consequent = block(this.emitRange(outsideId, follow, new Set(visited)));
          this.popScope();
          // This arm cannot supply bindings to the continuing edge. Shared
          // exit work may also be reached by another guard, so its emission
          // state is local to this arm; allocated AST names remain reserved.
          this.restore(savedEnv, savedOpen, savedConsumed, savedPending);
          this.restorePendings(savedPendingState);
          this.emitted.clear();
          for (const id of savedEmitted) this.emitted.add(id);
          this.phiNames.clear();
          for (const [key, name] of savedPhis) this.setPhiName(key, name);
          this.declaredPhis.clear();
          for (const key of savedDeclared) this.declaredPhis.add(key);
          statements.push({kind: "if", test, consequent, branches: []});
          return {statements, follow: thenInside ? thenId : elseId};
        }
      }
    }

    const gate = this.tryProjectedGuard(basic, stop, visited);
    if(gate) return gate;
    const candidateJoin = this.joinOf(basic) ?? this.returningBranchJoin(basic, stop);
    // An inner conditional can post-dominate beyond the enclosing arm's
    // boundary (for example one arm continues and another reaches a shared
    // loop tail). A reachability-based candidate can also be bypassed on a
    // path to that boundary. Stop at the enclosing boundary in either case;
    // consuming its tail here and after the outer if executes assignments twice.
    const outerStop = stop === undefined ? undefined : this.ir.cfg.blocks[stop];
    const outerReturn = outerStop?.instructions.at(-1);
    const outerReturns = outerReturn?.opcode === Opcode.RETURN && outerReturn.b !== 0 &&
      outerStop!.instructions.slice(0,-1).every(i => i.opcode === Opcode.NOP ||
        (i.opcode === Opcode.LOADB && i.c === 0) || i.opcode === Opcode.LOADK ||
        i.opcode === Opcode.LOADKX || i.opcode === Opcode.LOADN || i.opcode === Opcode.LOADNIL ||
        i.opcode === Opcode.MOVE);
    // A nested guard can terminate at a separate open RETURN even when
    // its enclosing arm is bounded by a different, terminal fixed return.
    // Keep the outer stop intact and emit each open pack with its producer.
    const separateReturn = candidateJoin !== undefined && activeLoop === undefined &&
      (stop === undefined || (stop !== candidateJoin && outerReturns)) &&
      this.terminalPathPackJoins.has(candidateJoin);
    const detachedBoundary = activeLoop && stop !== undefined && candidateJoin !== undefined &&
      !activeLoop.blocks.includes(basic.id) && !activeLoop.blocks.includes(candidateJoin) &&
      !this.openPacks.size && this.pendingStack.every(pending => pending.flushed)
      ? (id: number) => {
        const tail = this.loopTails.get(activeLoop);
        return id === this.loopFollow(activeLoop) || id === tail?.entry || id === tail?.follow ||
          this.isPureLoopLatch(id, activeLoop);
      } : undefined;
    const join = separateReturn ? undefined : stop !== undefined && candidateJoin !== undefined &&
      !keepsEarlierLocalJoin(this.ir, basic, activeLoop, candidateJoin, stop, visited, this.emitted, detachedBoundary,
        this.openPacks.size === 0 && this.pendingStack.every(pending => pending.flushed)) &&
      !this.ir.dominators.dominates(stop, basic.id) &&
      (this.reachesWithoutBackedge(stop, candidateJoin) ||
        (activeLoop?.blocks.includes(stop) &&
          this.reachesWithoutBackedge(basic.id, stop, candidateJoin))) ? stop : candidateJoin;
    if (join === undefined) {
      const activate = separateReturn && !this.activeTerminalPathPackJoins.has(candidateJoin);
      if (activate) this.activeTerminalPathPackJoins.add(candidateJoin);
      // Terminal branch: emit the if without a follow; both arms end on their own.
      this.consumed.add(last.pc);
      const statements = this.emitStraight(basic);
      const test = this.conditionFrom(last, true);
      const branchEnv = new Map(this.env);
      const branchEmitted = this.emitted.checkpoint();
      const branchConsumed = this.consumed.checkpoint();
      const branchPhis = new Map(this.phiNames);
      const branchDeclared = new Set(this.declaredPhis);
      this.pushScope();
      const consequent = block(this.emitRange(thenId, stop, new Set(visited)));
      this.popScope();
      // With no post-dominating join, shared terminal regions belong to both
      // alternatives. Emission and register state in one arm cannot suppress
      // a return (or supply a value) in the other.
      this.env.clear();
      for (const [register, binding] of branchEnv) this.env.set(register, binding);
      this.emitted.rewind(branchEmitted);
      this.consumed.rewind(branchConsumed);
      this.phiNames.clear();
      for (const [key, name] of branchPhis) this.setPhiName(key, name);
      this.declaredPhis.clear();
      for (const key of branchDeclared) this.declaredPhis.add(key);
      this.pushScope();
      const alternateStmts = this.emitRange(elseId, stop, new Set(visited));
      this.popScope();
      statements.push({
        kind: "if",
        test,
        consequent,
        branches: [],
        alternate: alternateStmts.length > 0 ? block(alternateStmts) : undefined,
      });
      if (activate) this.activeTerminalPathPackJoins.delete(candidateJoin);
      return { statements, follow: undefined };
    }

    const valueIf = this.tryValueIf(basic, thenId, elseId, join, last);
    if (valueIf) {
      return valueIf;
    }

    this.consumed.add(last.pc);
    const statements = this.emitStraight(basic);
    this.declareJoinPhis(join, statements);
    this.bindSharedOpenBranchCells(basic.id, thenId, elseId, join);
    // Copies made before the split keep the old value on either path. Taking
    // separate snapshots inside each arm loses them when branchEnv is restored
    // at the join, and those branch locals cannot be referenced afterward.
    for (const phi of this.ir.ssa.phis.get(join) ?? []) {
      const binding = this.env.get(phi.register);
      const name = this.phiNames.get(`phi:${join}:${phi.register}`);
      if (binding?.name && (binding.forwardRef || name === binding.name))
        statements.push(...this.snapshotRegisterAliases(phi.register, binding.name));
    }
    // A register can be dead at the join and still own the local read by
    // a different, live register. That old copy has no phi of its own.
    // Freeze it outside both arms before either can reuse the owner.
    statements.push(...this.snapshotBranchOwnerAliases(basic.id, thenId, elseId, join));
    let test = this.conditionFrom(last, true);
    const shared = this.trySharedGuard(basic, join, stop, visited);
    if (shared) test = shared.test;
    const branchEnv = new Map(this.env);
    const branchEmitted = this.emitted.checkpoint();
    const branchConsumed = this.consumed.checkpoint();
    this.pushScope();
    const consequent = block(this.emitRange(shared?.body ?? thenId, join, new Set(visited)));
    const consequentEnv = new Map(this.env);
    this.popScope();
    this.env.clear();
    for (const [register, binding] of branchEnv) this.env.set(register, binding);
    this.emitted.rewind(branchEmitted);
    this.consumed.rewind(branchConsumed);
    this.pushScope();
    const alternateStmts = this.emitRange(shared ? shared.alternate ?? join : elseId, join, new Set(visited));
    const alternateEnv = new Map(this.env);
    this.popScope();
    // Only the split's live bindings and the join's phis survive both arms.
    // Branch-local temporaries have no lexical ownership after the join.
    this.env.clear();
    for (const [register, binding] of branchEnv) {
      const closedOnBoth = binding.forwardRef && [consequentEnv, alternateEnv].every(env => {
        const end = env.get(register);
        return end && end.name === binding.name && !end.forwardRef && end.alias;
      });
      // CLOSEUPVALS changes cell ownership even when the register has no live
      // SSA phi. Reusing the slot after both arms close it must make a new local.
      this.env.set(register, closedOnBoth ? {...binding, forwardRef: false, alias: true} : binding);
    }
    for (const phi of this.ir.ssa.phis.get(join) ?? []) {
      // Both paths still own the same open cell. Rebinding the register to
      // an older phi name would detach subsequent writes from its closures.
      const cell = branchEnv.get(phi.register);
      if (cell?.forwardRef && [consequentEnv, alternateEnv].every(env => {
        const owner = env.get(phi.register);
        return owner?.forwardRef && owner.name === cell.name;
      })) continue;
      const name = this.phiNames.get(`phi:${join}:${phi.register}`);
      if (name && this.isDeclaredInScope(name)) {
        // Restoring branchEnv also restores its pre-branch open-cell marker.
        // A close in either arm must not be undone by that environment reset.
        const openOnBothPaths = [consequentEnv, alternateEnv].every(env => {
          const binding = env.get(phi.register);
          return binding?.name === name && !binding.alias && binding.forwardRef;
        });
        this.bindPhi(phi.register, name, openOnBothPaths);
      }
    }
    // Put the work on the sole arm when this also removes a negation
    // from the reconstructed predicate. Neither invert a comparison nor
    // introduce a negative guard that wasn't already there.
    const ifStmt: Statement = consequent.statements.length === 0 && alternateStmts.length > 0 &&
      test.kind === "unary" && test.op === "not" &&
      (test.argument.kind !== "unary" || test.argument.op !== "not") ? {
      kind: "if",
      test: test.argument,
      consequent: block(alternateStmts),
      branches: [],
    } : {
      kind: "if",
      test,
      consequent,
      branches: [],
      alternate: alternateStmts.length > 0 ? block(alternateStmts) : undefined,
    };
    // Fuse `if a then <if b then X end> end` into `if a and b then X end`.
    const fused = fuseGuardChain(ifStmt);
    return { statements: [...statements, fused], follow: join, followIsJoin: true };
  }

  /** A chain of three comparisons enters one work lane. Its remaining
   * edge tests a genuine early RETURN before reaching the continuation.
   * The effectful lane is not assumed to terminate, even if its callee is
   * named error. Keep the early return and rejoin only native edges. */
  private tryProjectedGuard(basic:BasicBlock,stop:number|undefined,visited:Set<number>):
    {statements:Statement[];follow:number;followIsJoin:true}|undefined {
    if(this.currentLoop()||this.innermostLoopContaining(basic.id)||basic.successors.length!==2||
       this.openPacks.size||this.pendingStack.some(p=>!p.flushed))return undefined;
    const first=basic.instructions.at(-1);
    if(first?.opcode!==Opcode.JUMPIFEQ&&first?.opcode!==Opcode.JUMPIFNOTEQ)return undefined;
    const cfg=this.ir.cfg;
    const unique=(b:BasicBlock,parents:number[])=>b.predecessors.filter(i=>!cfg.blocks[i]?.unreachable).length===parents.length&&
      parents.every(i=>b.predecessors.includes(i));
    const other=(b:BasicBlock,current:number)=>b.successors.length===2&&b.successors.includes(current)
      ?b.successors.find(x=>x!==current):undefined;
    const compare=(x:DecodedInstruction|undefined)=>x?.opcode===Opcode.JUMPIFEQ||x?.opcode===Opcode.JUMPIFNOTEQ;
    const setup=new Set([Opcode.NOP,Opcode.MOVE,Opcode.LOADK,Opcode.GETUPVAL,Opcode.GETIMPORT,Opcode.GETGLOBAL,Opcode.GETTABLEKS]);
    for(const hit of basic.successors){
      const second=cfg.blocks[other(basic,hit)??-1], effect=cfg.blocks[hit];
      const third=second&&cfg.blocks[other(second,hit)??-1];
      const exitGuard=third&&cfg.blocks[other(third,hit)??-1];
      if(!second||!third||!exitGuard||!effect||effect.successors.length!==1)continue;
      const join=effect.successors[0]!, exit=cfg.blocks[other(exitGuard,join)??-1];
      if(!exit||exit.successors.length||exit.instructions.length!==1||exit.instructions[0]?.opcode!==Opcode.RETURN||
         exit.instructions[0].b!==1||this.emitted.has(join)||this.loopsByHeader.has(join)||
         (this.ir.ssa.phis.get(join)?.length??0)!==0)continue;
      const parts=[second,third,exitGuard,effect,exit];
      if(new Set([basic.id,join,...parts.map(b=>b.id)]).size!==7||
        !unique(second,[basic.id])||!unique(third,[second.id])||!unique(exitGuard,[third.id])||
        !unique(effect,[basic.id,second.id,third.id])||!unique(exit,[exitGuard.id])||
        !unique(cfg.blocks[join]!,[exitGuard.id,effect.id])||
        parts.some(b=>b.unreachable||b.id===stop||this.emitted.has(b.id)||visited.has(b.id)||
          !this.ir.dominators.dominates(basic.id,b.id)||(this.ir.ssa.phis.get(b.id)?.length??0)!==0))continue;
      const guards=[second,third,exitGuard];
      if(guards.some(b=>b.instructions.length>8||!compare(b.instructions.at(-1))||
          b.instructions.slice(0,-1).some(i=>!setup.has(i.opcode))))continue;
      const calls=effect.instructions.filter(i=>i.call);
      if(!calls.length||effect.instructions.length>40||
        effect.instructions.some(i=>[Opcode.CAPTURE,Opcode.CLOSEUPVALS,Opcode.NEWCLOSURE,Opcode.DUPCLOSURE,
          Opcode.SETUPVAL,Opcode.GETVARARGS].includes(i.opcode)))continue;
      // O0/O1 can keep the scalar-looking format argument as a native open
      // pack. Admit it only when a neighboring NAMECALL consumes that pack
      // in the same basic block without overwriting any of its registers.
      if(effect.instructions.some((i,k)=>{
        if(!i.call||i.b!==0&&i.c!==0)return false;
        if(i.c===0){
          const method=effect.instructions[k+1],consumer=effect.instructions[k+2];
          return i.b===0||method?.opcode!==Opcode.NAMECALL||!consumer?.call||consumer.b!==0||consumer.c===0||
            method.a+2!==i.a||consumer.a!==method.a;
        }
        const method=effect.instructions[k-1],producer=effect.instructions[k-2];
        return method?.opcode!==Opcode.NAMECALL||!producer?.call||producer.b===0||producer.c!==0||
          method.a+2!==producer.a||i.a!==method.a;
      }))continue;
      this.liveness??=computeLiveness(cfg);
      if([...guards,effect].some(b=>b.instructions.some(i=>this.consumed.has(i.pc)||i.defs.some(r=>
        this.liveness!.liveOut[b.id]?.has(r)||this.env.get(r)?.forwardRef))))continue;
      const restorePoint=()=>{
        const savedEnv=new Map(this.env),savedOpen=new Set(this.openPacks),savedConsumed=new Set(this.consumed);
        const savedEmitted=new Set(this.emitted),savedPending=[...this.pendingStack],savedPendingState=this.snapshotPendings();
        const savedNames={allocator:this.allocator.checkpoint(),functionCount:this.reconstructionNames.functions.length};
        const savedScopes=this.scopeStack.map(x=>new Set(x)),savedPhis=new Map(this.phiNames),savedDeclared=new Set(this.declaredPhis);
        return ()=>{
          this.restoreValueIf(savedEnv,savedOpen,savedConsumed,savedPending,savedPendingState,savedNames,savedScopes,savedPhis,savedDeclared);
          this.emitted.clear(); for(const id of savedEmitted)this.emitted.add(id);
        };
      };
      const undo=restorePoint();
      this.consumed.add(first.pc);
      const statements=this.emitStraight(basic);
      const one=this.conditionFrom(first,basic.fallthrough===hit);
      const tests:[Expression,...Expression[]]=[one];
      for(const [i,guard] of guards.entries()){
        const rollback=restorePoint(),last=guard.instructions.at(-1)!;
        const previous=this.emitStraight(guard);
        const value=previous.length===0?this.conditionFrom(last,guard.fallthrough===(i===2?exit.id:hit)):undefined;
        rollback();
        if(!value)break;
        tests.push(value);
      }
      if(tests.length!==4){undo();continue;}
      const savedEnv=new Map(this.env),savedOpen=new Set(this.openPacks);
      const savedPending=[...this.pendingStack],savedPendingState=this.snapshotPendings();
      const savedPhis=new Map(this.phiNames),savedDeclared=new Set(this.declaredPhis);
      this.pushScope();
      const consequent=block(this.emitRange(effect.id,join,new Set(visited)));
      this.popScope();
      this.env.clear(); for(const [r,v] of savedEnv)this.env.set(r,v);
      this.openPacks.clear(); for(const r of savedOpen)this.openPacks.add(r);
      this.restorePendings(savedPendingState);
      this.pendingStack.splice(0,this.pendingStack.length,...savedPending);
      this.phiNames.clear(); for(const [k,v] of savedPhis)this.phiNames.set(k,v);
      this.declaredPhis.clear(); for(const k of savedDeclared)this.declaredPhis.add(k);
      for(const part of [...guards,exit]){
        this.emitted.add(part.id);
        for(const i of part.instructions)this.consumed.add(i.pc);
      }
      const disjoin=(left:Expression,right:Expression):Expression=>({kind:"binary",op:"or",left,right});
      statements.push({kind:"if",test:disjoin(disjoin(one,tests[1]!),tests[2]!),consequent,
        branches:[{test:tests[3]!,body:block([{kind:"return",values:[]}])}]});
      return {statements,follow:join,followIsJoin:true};
    }
  }

  private trySharedGuard(
    basic: BasicBlock, follow: number, stop: number | undefined, visited: ReadonlySet<number>,
  ): {test: Expression; body: number; alternate?: number} | undefined {
    if (this.openPacks.size || this.pendingStack.some(pending => !pending.flushed)) return undefined;
    const region = sharedGuardRegion(this.ir, basic, follow);
    if (region) {
      const active = this.currentLoop();
      const ids = [...region.guards.map(guard => guard.id), ...region.region];
      if (!this.emitted.has(follow) && (!active || active.blocks.includes(follow)) &&
          !ids.some(id => id === stop || visited.has(id) || this.emitted.has(id) ||
            (active && (!active.blocks.includes(id) || id === active.header ||
              this.loopExit(id) !== undefined)) ||
            this.ir.cfg.blocks[id]!.instructions.some(insn => this.consumed.has(insn.pc) ||
              insn.defs.some(register => this.env.get(register)?.forwardRef)))) {
        let test = this.conditionFrom(basic.instructions.at(-1)!, basic.fallthrough === region.body.id);
        // These guards contain only their comparison (no pending definitions),
        // so each test can be rendered against the unchanged split environment.
        for (const guard of region.guards) {
          const comparison = guard.instructions[0]!;
          const right = this.conditionFrom(comparison, guard.fallthrough === region.body.id);
          test = {kind: "binary", op: "or", left: test, right};
          this.emitted.add(guard.id);
          this.consumed.add(comparison.pc);
        }
        return {test, body: region.body.id};
      }
    }
    this.liveness ??= computeLiveness(this.ir.cfg);
    const fork = twoSidedGuardRegion(this.ir, basic, follow, this.liveness);
    if (fork) {
      const active = this.currentLoop();
      const parts = [...fork.guards.slice(1).map(b=>b.id),...fork.region];
      if (!this.emitted.has(follow) && (!active || active.blocks.includes(follow)) &&
          (this.ir.ssa.phis.get(follow) ?? []).every(phi => {
            if (active?.latch===follow && fork.carriedIteratorRegisters.has(phi.register)) return true;
            const name=this.existingPhiName(phi.register), binding=this.env.get(phi.register);
            return name && !binding?.forwardRef && binding?.expression.kind==="identifier" &&
              binding.expression.name===name && name===this.phiNames.get(`phi:${follow}:${phi.register}`);
          }) && !parts.some(id=>id===stop || visited.has(id) || this.emitted.has(id) ||
            (active && (!active.blocks.includes(id) || id===active.header || this.loopExit(id)!==undefined)) ||
            this.ir.cfg.blocks[id]!.instructions.some(i=>this.consumed.has(i.pc) ||
              i.defs.some(reg=>this.env.get(reg)?.forwardRef)))) {
        const savedEnv=new Map(this.env), savedOpen=new Set(this.openPacks), savedConsumed=new Set(this.consumed);
        const savedEmitted=new Set(this.emitted), savedPending=[...this.pendingStack], savedPendingState=this.snapshotPendings();
        const savedNames={allocator:this.allocator.checkpoint(),functionCount:this.reconstructionNames.functions.length};
        const savedScopes=this.scopeStack.map(s=>new Set(s));
        const savedPhis=new Map(this.phiNames), savedDeclared=new Set(this.declaredPhis);
        const tests = new Map<number,Expression>([[basic.id,this.conditionFrom(basic.instructions.at(-1)!,true)]]);
        for (const part of fork.guards.slice(1)) {
          try {
            const setup=this.emitStraight(part);
            const condition=this.conditionFrom(part.instructions.at(-1)!,true);
            const test=setup.length ? foldSingleGuardScratch(setup,condition) : condition;
            if (!test) break;
            tests.set(part.id,test);
          } finally {
            this.restoreValueIf(savedEnv,savedOpen,savedConsumed,savedPending,savedPendingState,savedNames,
              savedScopes,savedPhis,savedDeclared);
            this.emitted.clear();
            for (const id of savedEmitted) this.emitted.add(id);
          }
        }
        if (tests.size===fork.guards.length) {
          const and=(left:Expression,right:Expression):Expression=>({kind:"binary",op:"and",left,right});
          const or=(left:Expression,right:Expression):Expression=>({kind:"binary",op:"or",left,right});
          const not=(argument:Expression):Expression=>argument.kind==="unary"&&argument.op==="not"
            ? argument.argument : {kind:"unary",op:"not",argument};
          const solve=(id:number,yes:number,no:number):Expression=>{
            if(id===yes)return lit(true);
            if(id===no)return lit(false);
            const test=tests.get(id)!, b=this.ir.cfg.blocks[id]!;
            if(b.fallthrough===yes&&b.branch===no)return test;
            if(b.branch===yes&&b.fallthrough===no)return not(test);
            if(b.fallthrough===yes)return or(test,solve(b.branch!,yes,no));
            if(b.branch===yes)return or(not(test),solve(b.fallthrough!,yes,no));
            if(b.fallthrough===no)return and(not(test),solve(b.branch!,yes,no));
            if(b.branch===no)return and(test,solve(b.fallthrough!,yes,no));
            // Factoring a shared suffix keeps the predicate in the program
            // once, but only if that suffix gates every route to this sink.
            const avoiding=(n:number,hit:number,skip:number,seen=new Set<number>()):boolean=>{
              if(n===skip)return false;
              if(n===hit)return true;
              if(n===yes||n===no||seen.has(n)||!tests.has(n))return false;
              seen.add(n);
              return this.ir.cfg.blocks[n]!.successors.some(next=>avoiding(next,hit,skip,seen));
            };
            for(const pivot of tests.keys()){
              if(pivot===id||!avoiding(b.fallthrough!,pivot,no)||!avoiding(b.branch!,pivot,no))continue;
              if(!avoiding(id,yes,pivot))return and(solve(id,pivot,no),solve(pivot,yes,no));
              if(!avoiding(id,no,pivot))return or(solve(id,yes,pivot),solve(pivot,yes,no));
            }
            return makeIfExpr(test,solve(b.fallthrough!,yes,no),solve(b.branch!,yes,no));
          };
          const test=solve(basic.id,fork.body.id,fork.alternate.id);
          for(const guard of fork.guards.slice(1)){
            this.emitted.add(guard.id);
            for(const i of guard.instructions)this.consumed.add(i.pc);
          }
          return {test,body:fork.body.id,alternate:fork.alternate.id};
        }
      }
    }
    const shape = sharedGuardShape(this.ir, basic, follow, this.liveness);
    if (!shape || this.openPacks.size > 0 || this.pendingStack.some(pending => !pending.flushed)) return undefined;
    const {guard, body} = shape;
    if ([guard, body].some(block => this.emitted.has(block.id) || block.instructions.some(insn =>
      this.consumed.has(insn.pc) || insn.defs.some(register => this.env.get(register)?.forwardRef)))) return undefined;
    const savedEnv = new Map(this.env), savedOpen = new Set(this.openPacks), savedConsumed = new Set(this.consumed);
    const savedEmitted = new Set(this.emitted);
    const savedPending = [...this.pendingStack], savedPendingState = this.snapshotPendings();
    const savedNames = {allocator: this.allocator.checkpoint(), functionCount: this.reconstructionNames.functions.length};
    const savedScopes = this.scopeStack.map(scope => new Set(scope));
    const savedPhis = new Map(this.phiNames), savedDeclared = new Set(this.declaredPhis);
    // Ordinary emission must produce only the condition expression. Any
    // snapshot, debug declaration or retained evaluation declines the fold.
    let right: Expression | undefined;
    try {
      const statements = this.emitStraight(guard);
      if (statements.length === 0)
        right = this.conditionFrom(guard.instructions.at(-1)!, guard.fallthrough === body.id);
    } finally {
      this.restoreValueIf(savedEnv, savedOpen, savedConsumed, savedPending,
        savedPendingState, savedNames, savedScopes, savedPhis, savedDeclared);
      this.emitted.clear();
      for (const id of savedEmitted) this.emitted.add(id);
    }
    if (!right) return undefined;
    const left = this.conditionFrom(basic.instructions.at(-1)!, basic.fallthrough === body.id);
    this.emitted.add(guard.id);
    for (const insn of guard.instructions) this.consumed.add(insn.pc);
    return {test: {kind: "binary", op: "or", left, right}, body: body.id};
  }

  private joinOf(basic: BasicBlock): number | undefined {
    if (basic.fallthrough === undefined || basic.branch === undefined) {
      return undefined;
    }
    const structured = this.ir.structure.ifFollow.get(basic.id);
    const ipdom = structured ?? this.ir.postDominators.ipdom[basic.id];
    const loop = this.currentLoop() ?? this.innermostLoopContaining(basic.id);
    const inIteration = (selected: number): number => {
      if (!loop || !loop.blocks.includes(selected)) return selected;
      this.liveness ??= computeLiveness(this.ir.cfg);
      return findIterationContinuation(this.ir, basic, loop, selected, this.liveness, this.emitted) ?? selected;
    };
    if (ipdom !== undefined && ipdom >= 0 && ipdom < this.ir.cfg.blocks.length && ipdom !== basic.id) {
      if (!loop || loop.blocks.includes(ipdom)) {
        return inIteration(ipdom);
      }
      // The immediate post-dominator leaves the loop (e.g. a break in one
      // branch); the structural join is where the non-exiting flows merge.
      return inIteration(this.commonJoin(basic.fallthrough, basic.branch, undefined) ?? ipdom);
    }
    // Reachability alone does not establish a join: an alternative may
    // return before reaching that block. Terminal regions have no follow.
    // The loop-local fallback can join surviving paths within the iteration,
    // but a shared early return outside the loop is only conditionally reached.
    // Hoisting it after the branch would also return on the backedge path.
    const localJoin = loop ? this.commonJoin(basic.fallthrough, basic.branch, undefined) : undefined;
    return localJoin !== undefined && loop?.blocks.includes(localJoin) ? inIteration(localJoin) : undefined;
  }

  /** Acyclic guards can share a continuation even when some paths return
   * before it. Prove that every other path actually returns, rather than
   * treating reachability alone as a post-dominator. This bounded case has
   * no loop escapes or cell lifetime changes on surviving paths. Incoming
   * phis require an explicit definition on every immediate predecessor. */
  private returningBranchJoin(basic: BasicBlock, stop: number | undefined): number | undefined {
    if (basic.fallthrough === undefined || basic.branch === undefined ||
        this.currentLoop() || this.innermostLoopContaining(basic.id)) return undefined;
    const join = this.commonJoin(basic.fallthrough, basic.branch, stop);
    if (join === undefined || join === basic.id || this.emitted.has(join) || this.loopsByHeader.has(join)) return undefined;
    this.liveness ??= computeLiveness(this.ir.cfg);
    const live = this.liveness.liveIn[join] ?? new Set<number>();
    const merged = new Set((this.ir.ssa.phis.get(join) ?? []).map(phi => phi.register));
    const before = (start: number): Set<number> | undefined => {
      const states = new Map<number, 1 | 2>();
      const seen = new Set<number>();
      const pending: Array<[number, boolean]> = [[start, false]];
      while (pending.length) {
        const [id, complete] = pending.pop()!;
        if (id === join) continue;
        // A return is the only permitted way around this continuation.
        // Reaching an enclosing region's end cannot be relabeled a return.
        if (id === stop || id === basic.id) return undefined;
        if (complete) { states.set(id, 2); continue; }
        if (states.get(id) === 1) return undefined;
        if (states.get(id) === 2) continue;
        const block = this.ir.cfg.blocks[id];
        if (!block || block.unreachable || this.emitted.has(id) || seen.size >= 2048) return undefined;
        seen.add(id);
        states.set(id, 1);
        const returns = block.successors.length === 0 && block.instructions.at(-1)?.opcode === Opcode.RETURN;
        if (block.instructions.some((insn, index) => insn.defs.some(register => live.has(register) && !merged.has(register)) ||
            insn.opcode === Opcode.CAPTURE ||
            (insn.opcode === Opcode.CLOSEUPVALS && !(returns && index === block.instructions.length - 2)) ||
            insn.opcode === Opcode.NEWCLOSURE || insn.opcode === Opcode.DUPCLOSURE)) return undefined;
        if (block.successors.length === 0) {
          if (block.instructions.at(-1)?.opcode !== Opcode.RETURN) return undefined;
          states.set(id, 2);
          continue;
        }
        pending.push([id, true]);
        for (const successor of block.successors) pending.push([successor, false]);
      }
      return seen;
    };
    const thenNodes = before(basic.fallthrough);
    if (!thenNodes) return undefined;
    const elseNodes = before(basic.branch);
    if (!elseNodes || [...thenNodes].some(id => elseNodes.has(id))) return undefined;
    // An untouched incoming phi operand can use the declared cell's
    // initial nil, but only if SSA links it back to this split's LOADNIL.
    // A predecessor retaining any older runtime value still requires a
    // separate dataflow/lifetime proof.
    const phis=this.ir.ssa.phis.get(join)??[];
    for (const predecessor of this.ir.cfg.blocks[join]!.predecessors) {
      const block = this.ir.cfg.blocks[predecessor]!;
      if (block.unreachable||!phis.length) continue;
      if(!thenNodes.has(predecessor)&&!elseNodes.has(predecessor))return undefined;
      for(const phi of phis){
        if(block.instructions.some(insn=>insn.defs.includes(phi.register)))continue;
        const incoming=phi.operands.find(x=>x.pred===predecessor);
        const value=incoming&&this.ir.ssa.values[incoming.value];
        if(value?.block!==basic.id||value.register!==phi.register||value.instruction?.opcode!==Opcode.LOADNIL||
           this.env.get(phi.register)?.forwardRef)return undefined;
      }
    }
    return join;
  }

  private commonJoin(a: number, b: number, stop: number | undefined): number | undefined {
    const distances = (start: number): Map<number, number> => {
      const result = new Map<number, number>();
      const pending: Array<[number, number]> = [[start, 0]];
      while (pending.length > 0) {
        const [current, distance] = pending.shift()!;
        if (result.has(current)) {
          continue;
        }
        result.set(current, distance);
        if (current === stop) {
          continue;
        }
        for (const successor of this.ir.cfg.blocks[current]?.successors ?? []) {
          if (!this.ir.dominators.dominates(successor, current)) {
            pending.push([successor, distance + 1]);
          }
        }
      }
      return result;
    };
    const fromA = distances(a);
    const fromB = distances(b);
    const joins = [...fromA.keys()].filter((id) => fromB.has(id));
    joins.sort((left, right) => {
      const leftMax = Math.max(fromA.get(left)!, fromB.get(left)!);
      const rightMax = Math.max(fromA.get(right)!, fromB.get(right)!);
      return leftMax - rightMax || fromA.get(left)! + fromB.get(left)! - fromA.get(right)! - fromB.get(right)!;
    });
    return joins[0];
  }

  private reachesWithoutBackedge(start: number, target: number, avoid?: number): boolean {
    const seen = new Set<number>();
    const pending = [start];
    while (pending.length) {
      const current = pending.pop()!;
      if (current === avoid) continue;
      if (current === target) return true;
      if (seen.has(current)) continue;
      seen.add(current);
      for (const successor of this.ir.cfg.blocks[current]?.successors ?? []) {
        if (!this.ir.dominators.dominates(successor, current)) pending.push(successor);
      }
    }
    return false;
  }

  /** Both branches can capture an existing outer slot before the final
   * reaching write. A nested phi must not introduce a new local when the
   * real cell stays open across the split and the join reads that slot. */
  private bindSharedOpenBranchCells(split: number, thenId: number, elseId: number, join: number): void {
    const cfg = this.ir.cfg, phis = this.ir.ssa.phis.get(join);
    if (!phis?.length || thenId === join || elseId === join ||
        !this.ir.postDominators.postDominates(join, thenId) ||
        !this.ir.postDominators.postDominates(join, elseId)) return;
    const scan = (start: number) => {
      const seen = new Set<number>(),todo = [start],captured = new Set<number>();
      let closesFrom = Infinity, fuel = 700;
      while (todo.length) {
        const id = todo.pop()!;
        if (id === join || seen.has(id)) continue;
        if (id === split || seen.size >= 40 || !this.ir.dominators.dominates(split,id)) return undefined;
        seen.add(id);
        const block = cfg.blocks[id];
        if (!block || block.unreachable || !block.successors.length) return undefined;
        for (const i of block.instructions) {
          if (--fuel < 0) return undefined;
          if (i.capture?.type === CaptureType.REF) captured.add(i.capture.source);
          if (i.opcode === Opcode.CLOSEUPVALS) closesFrom = Math.min(closesFrom,i.a);
        }
        todo.push(...block.successors);
      }
      return { captured, closesFrom };
    };
    const a = scan(thenId), b = scan(elseId);
    if (!a || !b) return;
    for (const {register} of phis) {
      const owner = this.env.get(register);
      if (!owner?.name || !owner.pinned || owner.alias || owner.forwardRef ||
          this.phiNames.get(`phi:${join}:${register}`) !== owner.name || !this.isDeclaredInScope(owner.name) ||
          !a.captured.has(register) || !b.captured.has(register) ||
          register >= Math.min(a.closesFrom,b.closesFrom)) continue;
      this.env.set(register,{...owner,forwardRef:true});
    }
  }

  private declareJoinPhis(join: number, statements: Statement[], outerScopes = 0): void {
    if (this.isTerminalVarargJoin(join)) return;
    for (const phi of this.ir.ssa.phis.get(join) ?? []) {
      const key = `phi:${join}:${phi.register}`;
      const established = this.phiNames.get(key);
      const reused = established && this.isDeclaredInScope(established)
        ? established : this.existingPhiName(phi.register);
      if (reused) {
        this.setPhiName(key, reused);
        this.declaredPhis.add(key);
        continue;
      }
      const name = this.phiNameFor(key, phi.register, this.ir.cfg.blocks[join]!.startPc);
      // A shared CFG region may be emitted in more than one alternative.
      // Its phi cache survives that walk, but a sibling's declaration does
      // not belong to the current lexical scope.
      if (!this.isDeclaredInScope(name)) {
        this.declaredPhis.add(key);
        statements.push({ kind: "local", names: [name], values: [] });
        this.scopeStack[this.scopeStack.length - 1 - outerScopes]!.add(name);
      }
      // The phi name is bound by the branch defines themselves (phiBinding
      // consults the join's phi); pre-setting it here would make a temporary
      // define inside a branch (e.g. GETIMPORT before CALL) reuse the name.
    }
  }

  private setPhiName(key: string, name: string): void {
    for (const member of this.phiFamilies.get(key) ?? [key]) this.phiNames.set(member, name);
  }

  private phiNameFor(key: string, register: number, pc: number, reuse = true): string {
    const existing = this.phiNames.get(key);
    if (existing) {
      return existing;
    }
    const blockMatch = /^phi:(\d+):(\d+)$/.exec(key);
    if (blockMatch) {
      const loopName = this.loopPhiNames.get(`${blockMatch[1]}:${blockMatch[2]}`);
      if (loopName) {
        if ((this.phiFamilies.get(key)?.size ?? 0) > 1) this.phiFamilyWritesAreComplete = false;
        this.phiNames.set(key, loopName);
        return loopName;
      }
    }
    const reused = reuse ? this.existingPhiName(register) : undefined;
    if (reused) {
      this.setPhiName(key, reused);
      return reused;
    }
    const debug = debugNameAt(this.proto, register, pc);
    const name = debug ? this.allocator.take(debug) : this.allocator.reserve("result");
    this.setPhiName(key, name);
    return name;
  }

  // ------------------------------------------- boolean pattern (LOADB pairs)

  private tryBooleanAssign(
    basic: BasicBlock,
    thenId: number,
    elseId: number,
    last: DecodedInstruction,
  ): { statements: Statement[]; follow: number | undefined } | undefined {
    const thenBlock = this.ir.cfg.blocks[thenId];
    const elseBlock = this.ir.cfg.blocks[elseId];
    if (!thenBlock || !elseBlock) {
      return undefined;
    }
    const thenInsn = thenBlock.instructions[0];
    const elseInsn = elseBlock.instructions[0];
    if (
      thenBlock.instructions.length !== 1 ||
      elseBlock.instructions.length !== 1 ||
      thenInsn?.opcode !== Opcode.LOADB ||
      elseInsn?.opcode !== Opcode.LOADB ||
      thenInsn.a !== elseInsn.a ||
      thenInsn.b === elseInsn.b
    ) {
      return undefined;
    }
    const join = this.joinOf(basic);
    if (join === undefined) {
      return undefined;
    }
    const walk = this.tryBooleanGuardPrelude(basic, thenInsn.a);
    if (!walk) return undefined;
    const thenValue = thenInsn.b !== 0;
    let jumpCond = this.conditionFrom(last, false);
    if(last.opcode===Opcode.JUMPIFEQ&&basic.predecessors.length>=2&&jumpCond.kind==="binary"&&
       jumpCond.left.kind==="identifier"&&jumpCond.right.kind==="identifier"&&
       last.a!==last.aux&&last.a<this.proto.numParams&&last.aux!==undefined&&last.aux<this.proto.numParams){
      jumpCond={...jumpCond,comparisonSite:{ownerProtoId:this.proto.id,pc:last.originalPc??last.pc}};
    }
    const expr: Expression = thenValue ? { kind: "unary", op: "not", argument: jumpCond } : jumpCond;
    this.consumed.add(last.pc);
    const usedAfterJoin = this.usedAfterPc(this.ir.cfg.blocks[join]!.startPc, thenInsn.a);
    const mergedName = this.phiNameFor(`phi:${join}:${thenInsn.a}`, thenInsn.a, this.ir.cfg.blocks[join]!.startPc);
    // If the complete comparison precedes a distinct lookup in the join,
    // an effectful guard cannot be folded into a later call argument/arm.
    const preserve = this.lookupBeforeGuardUse(this.ir.cfg.blocks[join]!.instructions, thenInsn.a) &&
      (expr.kind === "binary" || (expr.kind === "unary" && expr.argument.kind === "binary"));
    const result = this.define(thenInsn.a, expr, last, usedAfterJoin || preserve, mergedName);
    if (preserve) for (const statement of result) {
      if (statement.kind === "local") statement.preserveEvaluationOrder = true;
    }
    const statements = [...walk.statements, ...result];
    return { statements, follow: join };
  }

  private tryBooleanGuardPrelude(basic: BasicBlock, register: number): { statements: Statement[] } | undefined {
    // A lone terminator has no speculative instruction to execute. With
    // no pending table to flush, the guard walk cannot change reconstruction
    // state or fail, so do not copy the whole allocator and CFG state.
    if (basic.instructions.length === 1 && this.pendingStack.every(pending => pending.flushed))
      return this.walkGuardBlock(basic, register);
    // A failed boolean pattern is speculative just like a value-if. Its
    // prelude may have reused key/value registers or materialized tables.
    // Restore all of that state before ordinary statement reconstruction.
    const savedEnv = new Map(this.env);
    const savedOpen = new Set(this.openPacks);
    const savedConsumed = this.consumed.checkpoint();
    const savedPending = [...this.pendingStack];
    const savedPendingState = this.snapshotPendings();
    const savedNames = { allocator: this.allocator.checkpoint(), functionCount: this.reconstructionNames.functions.length };
    const savedScopes = this.scopeStack.map(scope => new Set(scope));
    const savedPhiNames = new Map(this.phiNames);
    const savedDeclaredPhis = new Set(this.declaredPhis);
    const walk = this.walkGuardBlock(basic, register);
    if (!walk) {
      this.restoreValueIf(savedEnv, savedOpen, savedConsumed, savedPending,
        savedPendingState, savedNames, savedScopes, savedPhiNames, savedDeclaredPhis);
      return undefined;
    }
    this.consumed.commit();
    return walk;
  }

  // ------------------------------------------------- short-circuit values

  private tryValueIf(
    basic: BasicBlock,
    thenId: number,
    elseId: number,
    join: number,
    last: DecodedInstruction,
  ): { statements: Statement[]; follow: number | undefined } | undefined {
    const phis = this.ir.ssa.phis.get(join);
    if (!phis || phis.length !== 1) {
      return undefined;
    }
    const t = phis[0]!.register;
    // A comparison that skips an assignment is not a truthiness selection
    // of the destination register. Keep its statements and condition intact.
    if (elseId === join &&
        (last.a !== t || (last.opcode !== Opcode.JUMPIF && last.opcode !== Opcode.JUMPIFNOT))) {
      return undefined;
    }
    // These two isolated arms replace the result slot before joining.
    // Any earlier occupant belongs to the prelude, including calls and
    // subsequent copies that must remain in order before the guard.
    const explicitPacket = this.explicitTruthyCopy(last, thenId, elseId, join, t);
    const isolated = (id: number) => {
      const arm = this.ir.cfg.blocks[id];
      return arm?.predecessors.length === 1 && arm.predecessors[0] === basic.id &&
        arm.successors.length === 1 && arm.successors[0] === join;
    };
    const trueWrites = this.ir.cfg.blocks[thenId]?.instructions.filter(i => i.defs.includes(t));
    const trueWrite = trueWrites?.[0];
    const armsOverwrite = explicitPacket && isolated(thenId) && isolated(elseId) &&
      trueWrites?.length === 1 && trueWrite?.opcode === Opcode.MOVE && trueWrite.b === last.a;
    const savedEnv = new Map(this.env);
    const savedOpen = new Set(this.openPacks);
    const savedConsumed = this.consumed.checkpoint();
    const savedPending = [...this.pendingStack];
    const savedPendingState = this.snapshotPendings();
    const savedNames = { allocator: this.allocator.checkpoint(), functionCount: this.reconstructionNames.functions.length };
    const savedScopes = this.scopeStack.map((scope) => new Set(scope));
    // Failed speculative paths must roll back cached phi bindings together
    // with the name allocator; otherwise a subsequent value may reuse a name.
    const savedPhiNames = new Map(this.phiNames);
    const savedDeclaredPhis = new Set(this.declaredPhis);
    // Walk the guard block itself: it may hold the value (e.g. `t = x or y`)
    // while its other statements are ordinary prelude statements.
    const basicWalk = this.walkGuardBlock(basic, armsOverwrite ? undefined : t);
    if (!basicWalk) {
      this.restoreValueIf(savedEnv, savedOpen, savedConsumed, savedPending, savedPendingState, savedNames, savedScopes, savedPhiNames, savedDeclaredPhis);
      return undefined;
    }
    const basicValue = basicWalk.value;
    // The branch reads the register after its prelude. Earlier contents may
    // belong to a different value that reused the same physical register.
    const condReg = this.readRegister(last.a, last);
    // The value `t` carries when the jump is taken: the guard block's define,
    // or the pre-existing binding when the block only tests the register.
    const guardValue = basicValue ?? condReg;
    // Branch dry runs reuse temporary registers, including BOTH operands of
    // the comparison. Capture the guard after its prelude, before either arm.
    const guardTest = this.conditionFrom(last, true);
    const guardEnv = new Map(this.env);
    const restoreGuardEnv = (): void => {
      this.env.clear();
      for (const [register, binding] of guardEnv) this.env.set(register, binding);
    };

    const thenPath = this.walkValuePath(thenId, join, t, elseId);
    if (!thenPath || (thenPath.value === undefined && basicValue === undefined)) {
      this.restoreValueIf(savedEnv, savedOpen, savedConsumed, savedPending, savedPendingState, savedNames, savedScopes, savedPhiNames, savedDeclaredPhis);
      return undefined;
    }
    // Both alternatives start with the values at the split. In particular an
    // in-place update in one arm must not become the input of the other arm.
    restoreGuardEnv();
    const elseValue =
      elseId === join
        ? // The taken branch lands directly on the join: it carries the value
          // `t` had at the guard (`t = <cond> or <fallback>`).
          guardValue
        : this.buildElseValue(elseId, join, t);
    if (elseValue === undefined) {
      this.restoreValueIf(savedEnv, savedOpen, savedConsumed, savedPending, savedPendingState, savedNames, savedScopes, savedPhiNames, savedDeclaredPhis);
      return undefined;
    }

    const thenValue = thenPath.value ?? basicValue!;
    // Only truthiness branches permit replacing a selected value by and/or.
    // A comparison such as `x < 1 and 1 or x` also carries x on one arm, but
    // testing x itself would drop the comparison (all numbers are truthy).
    const truthiness = last.opcode === Opcode.JUMPIF || last.opcode === Opcode.JUMPIFNOT;
    const truthyValue = last.opcode === Opcode.JUMPIFNOT ? thenValue : elseValue;
    const falsyValue = last.opcode === Opcode.JUMPIFNOT ? elseValue : thenValue;
    // A short-circuit form carries the value already tested. Two
    // separately evaluated globals, calls, or properties are not one
    // value just because they have the same printed expression.
    const carriesTestedValue = (value:Expression) => value===condReg ||
      ((condReg.kind==="literal" || (condReg.kind==="identifier" && this.isDeclaredInScope(condReg.name))) &&
        sameExpr(value,condReg));
    const orForm = truthiness && thenPath.guards.length === 0 && carriesTestedValue(truthyValue);
    const andForm = truthiness && !orForm && thenPath.guards.length === 0 &&
      thenPath.value !== undefined && carriesTestedValue(falsyValue);
    // A genuine truthy arm can explicitly copy the input, then jump over a
    // separate fallback. Preserve its if-expression; a short-circuit or
    // carries the operand to the join instead. Only duplicate a lexical read.
    const explicitTruthyArm = orForm && explicitPacket && condReg.kind === "identifier" &&
      this.isDeclaredInScope(condReg.name);
    let expr: Expression;
    if (elseId === join && thenPath.guards.length === 0 && thenPath.value !== undefined) {
      // `JUMPIF t -> join`: the taken branch reuses the guard's value, so the
      // result is `t or <fallback>` (short-circuit).
      expr = { kind: "binary", op: last.opcode === Opcode.JUMPIFNOT ? "and" : "or", left: guardValue, right: thenValue };
    } else if (explicitTruthyArm) {
      expr = {kind:"if-expr",test:guardTest,consequent:thenValue,alternate:elseValue,branches:[],nativeExplicitChoice:true};
    } else if (orForm) {
      expr = { kind: "binary", op: "or", left: condReg, right: falsyValue };
    } else if (andForm) {
      expr = { kind: "binary", op: "and", left: condReg, right: truthyValue };
    } else if (thenPath.guards.length > 0) {
      expr = guardedValue(guardTest, thenPath.guards, thenValue, elseValue, thenPath.selectsTruthyResult);
    } else {
      expr = makeIfExpr(guardTest, thenValue, elseValue);
    }

    this.consumed.add(last.pc);
    // Restore the scope mutated by the dry runs; the final define declares the
    // value local (or assigns to an already-declared phi) in the true scope.
    this.scopeStack.length = 0;
    for (const scope of savedScopes) {
      this.scopeStack.push(new Set(scope));
    }
    // Guard preludes are retained statements, so their declarations survive
    // successful speculation. Only declarations from discarded value arms
    // must be rolled back.
    for (const statement of basicWalk.statements) {
      if (statement.kind === "local") statement.names.forEach(name => this.declareInScope(name));
      if (statement.kind === "function-decl" && statement.local) this.declareInScope(statement.name);
    }
    const usedAfterJoin = this.usedAfterPc(this.ir.cfg.blocks[join]!.startPc, t);
    restoreGuardEnv();
    const mergedName = this.phiNameFor(`phi:${join}:${t}`, t, this.ir.cfg.blocks[join]!.startPc);
    const statements = [...basicWalk.statements, ...this.define(t, expr, last, usedAfterJoin, mergedName)];
    this.consumed.commit();
    return { statements, follow: join };
  }

  private explicitTruthyCopy(
    last: DecodedInstruction, thenId: number, elseId: number, join: number, result: number,
  ): boolean {
    if (last.opcode !== Opcode.JUMPIFNOT || thenId === join || elseId === join) return false;
    const raw = normalizationSource(this.proto);
    const at = last.originalPc ?? last.pc;
    const ri = firstInstructionAtOrAfter(raw.instructions, at);
    const [start, copy, skip] = raw.instructions.slice(ri, ri + 3);
    const falseStart = this.ir.cfg.blocks[elseId]?.instructions[0];
    const joinStart = this.ir.cfg.blocks[join]?.instructions[0];
    return start?.pc === at && start.opcode === Opcode.JUMPIFNOT && start.a === last.a &&
      start.jumpTarget === (falseStart?.originalPc ?? falseStart?.pc) &&
      copy?.opcode === Opcode.MOVE && copy.a === result && copy.b === start.a &&
      skip?.opcode === Opcode.JUMP && skip.jumpTarget === (joinStart?.originalPc ?? joinStart?.pc);
  }

  /** Whether `register` is read (by a real use) at or after `pc`. */
  private usedAfterPc(pc: number, register: number): boolean {
    // This is a suffix-existence query, not reaching-definition liveness.
    // The final real read of each slot answers every such query exactly.
    if (!this.lastRealReadPc) {
      const final = new Map<number, number>();
      for (const insn of this.proto.instructions) {
        if (isFakeUse(insn.opcode)) continue;
        for (const reg of insn.uses) final.set(reg, insn.pc);
      }
      this.lastRealReadPc = final;
    }
    const last = this.lastRealReadPc.get(register);
    return last !== undefined && last >= pc;
  }

  /** A discarded register value can still invoke user code or throw. A
   * speculative scalar arm cannot represent that extra evaluation. */
  private hasDiscardedEvaluation(insn: DecodedInstruction): boolean {
    if (insn.defs.length !== 1) return false;
    const effect = effectOf(insn);
    if (!(effect === "metamethod" || effect === "global-read" || effect === "table-read" ||
        insn.call?.resultCount === 1)) return false;
    const reg = insn.defs[0]!;
    return this.useCount(reg, insn.pc) === 0 && !this.usedOutsideBlock(reg, insn);
  }

  /** Walk a value-if guard block: keep ordinary statements, capture the last
   * define of `t` (the value on the fallthrough path). */
  private walkGuardBlock(basic: BasicBlock, t: number | undefined): { statements: Statement[]; value?: Expression } | undefined {
    if (basic.instructions.length > 128) return undefined;
    const pendingSnapshot = this.snapshotPendings();
    const statements: Statement[] = [];
    let value: Expression | undefined;
    this.inDryRun = true;
    const fail = (): undefined => {
      this.inDryRun = false;
      this.restorePendings(pendingSnapshot);
      return undefined;
    };
    for (const insn of basic.instructions) {
      if (this.consumed.has(insn.pc) || isControlOnly(insn.opcode) || insn === basic.instructions.at(-1)) {
        continue;
      }
      if (this.hasDiscardedEvaluation(insn)) return fail();
      const target = this.writeTargetOf(insn);
      // This selected value would lose its declaration. A prelude read must
      // keep that evaluation at its original position, before independent
      // calls, metamethods or exceptions; ordinary reconstruction owns it.
      if (t !== undefined && value !== undefined && insn.uses.includes(t)) return fail();
      if (target === undefined) {
        // Mirror emitStraight: a table used by a non-write instruction (e.g. a
        // call argument) must be materialized before it is read.
        statements.push(...this.flushObserved(insn));
      } else if (insn.opcode === Opcode.SETLIST) {
        // The guard prelude survives successful speculation. Its SETLIST
        // operands need the same constructor snapshots as ordinary emission;
        // an unfinished child still has the previous register binding.
        statements.push(...this.flushObserved(insn, target));
      }
      // A dead definition can reuse the selection's destination register.
      // It is still an ordinary prelude evaluation; capturing it as the
      // selected value would discard its effects when both arms overwrite t.
      if (t !== undefined && insn.defs.includes(t) && this.useCount(t, insn.pc) > 0) {
        // Removing this scalar declaration would repeat its initializer in
        // both operands of a comparison. Ordinary reconstruction retains the
        // stored value and its identity before evaluating that condition.
        if ((basic.instructions.at(-1)?.uses.filter(register => register === t).length ?? 0) > 1) return fail();
        // Registers are reused; only the last define before the guard is the
        // value, but earlier definitions must not carry side effects we drop.
        const before = this.env.get(t);
        const produced = this.interpret(insn, target);
        // Alias snapshots are real prelude statements. A scalar value path
        // cannot absorb them by taking the first statement's initializer.
        if (produced.statements.length > 1) return fail();
        if (value !== undefined && produced.statements.length > 0) {
          return fail();
        }
        const captured = captureDefine(produced.statements, t) ?? this.capturedEnvDiff(before, t);
        if (captured === undefined) {
          return fail();
        }
        // The assignment is removed from the prelude, so subsequent reads
        // must see its captured value, not the old local occupying this slot.
        value = captured;
        this.env.set(t, { expression: captured, pinned: false, methodSelf: this.env.get(t)?.methodSelf });
        continue;
      }
      const before = this.env.get(insn.a);
      // These statements survive the successful guard walk. Their unused
      // results still have observable evaluations, unlike a value-only probe.
      this.inDryRun = false;
      const produced = this.interpret(insn, target);
      this.inDryRun = true;
      if (produced.pendingTable) {
        this.pendingStack.push(produced.pendingTable);
        continue;
      }
      if (produced.statements.length > 0) {
        statements.push(...produced.statements);
      } else if (insn.defs.length > 0 && this.capturedEnvDiff(before, insn.a) === undefined) {
        return fail();
      }
    }
    // Match emitStraight at the guard boundary: fields already written
    // must capture their values before either branch reuses a register.
    for (const pending of [...this.pendingStack].reverse()) {
      if (!pending.flushed && !this.carriesOpenListAcrossGuard(pending, basic)) statements.push(...this.flushPending(pending));
    }
    this.inDryRun = false;
    return { statements, value };
  }

  private walkValuePath(
    start: number,
    join: number,
    t: number,
    outerFallback: number,
  ): { guards: Expression[]; value?: Expression; selectsTruthyResult?: boolean } | undefined {
    const guards: Expression[] = [];
    let current = start;
    let seen = new Set<number>();
    while (current !== undefined && current !== join) {
      if (seen.has(current)) {
        return undefined;
      }
      seen.add(current);
      const block = this.ir.cfg.blocks[current];
      if (!block || block.unreachable) {
        return undefined;
      }
      const last = block.instructions.at(-1);
      if (last && isCompare(last.opcode) && block.successors.length === 2) {
        if (block.branch === outerFallback && !this.blockDefines(block, t)) {
          if (!this.dryRunBlock(block, t, () => undefined)) {
            return undefined;
          }
          guards.push(this.conditionFrom(last, true));
          current = block.fallthrough!;
          continue;
        }
        if (block.fallthrough === outerFallback) {
          // This expression contributes both the truthiness test and the
          // selected value. Only the taken edge directly to the join proves it.
          if (last.opcode !== Opcode.JUMPIF || last.a !== t || block.branch !== join) return undefined;
          const value = this.blockValue(block, join, t);
          if (value === undefined) {
            return undefined;
          }
          // The jump tests the value register itself: use the captured value
          // as the guard (a phi name bound during the dry run must not leak
          // into the expression).
          guards.push(value);
          return { guards, value, selectsTruthyResult: true };
        }
        return undefined;
      }
      const value = this.blockValue(block, join, t);
      return value !== undefined ? { guards, value } : undefined;
    }
    return { guards, value: undefined };
  }

  private buildElseValue(start: number, join: number, t: number): Expression | undefined {
    const block = this.ir.cfg.blocks[start];
    if (!block || block.unreachable) {
      return undefined;
    }
    const last = block.instructions.at(-1);
    if (last && isCompare(last.opcode) && block.successors.length === 2) {
      // An elseif owns its guard prelude, and its alternatives start with
      // the same register state. Capture the test before either arm reuses
      // its temporary registers. Unsupported preludes remain statements.
      if (this.blockDefines(block, t) || !this.dryRunBlock(block, t, () => undefined)) return undefined;
      const guard = this.conditionFrom(last, true);
      const guardEnv = new Map(this.env);
      const path = this.walkValuePath(block.fallthrough!, join, t, block.branch!);
      if (!path || path.value === undefined) {
        return undefined;
      }
      this.env.clear();
      for (const [register, binding] of guardEnv) this.env.set(register, binding);
      const elseValue = this.buildElseValue(block.branch!, join, t);
      if (elseValue === undefined) {
        return undefined;
      }
      return guardedValue(guard, path.guards, path.value, elseValue, path.selectsTruthyResult);
    }
    return this.blockValue(block, join, t);
  }

  private blockDefines(block: BasicBlock, t: number): boolean {
    return block.instructions.some((insn) => insn.defs.includes(t));
  }

  /** Dry-run a pure value block: only defines of `t` (captured) and single-use
   * temps are allowed; returns the value expression for `t`, or undefined. */
  private blockValue(block: BasicBlock, join: number, t: number): Expression | undefined {
    // This dry run consumes exactly one block. Merely reaching the join is
    // insufficient: an intervening branch can replace a nil/false value or
    // run observable work. Leave such paths to statement reconstruction.
    if (!block.successors.includes(join)) {
      return undefined;
    }
    let value: Expression | undefined;
    if (!this.dryRunBlock(block, t, (captured) => (value = captured))) {
      return undefined;
    }
    return value;
  }

  private dryRunBlock(block: BasicBlock, t: number, capture: (value: Expression) => void): boolean {
    // A branch this large belongs in a statement block, not one scalar expression.
    if (block.instructions.length > 128) return false;
    const saved = new Map(this.env);
    const pendingSnapshot = this.snapshotPendings();
    this.inDryRun = true;
    const fail = (): false => {
      this.inDryRun = false;
      this.env.clear();
      for (const [k, v] of saved) {
        this.env.set(k, v);
      }
      this.restorePendings(pendingSnapshot);
      return false;
    };
    for (const insn of block.instructions) {
      if (this.consumed.has(insn.pc) || isControlOnly(insn.opcode)) {
        continue;
      }
      if (this.hasDiscardedEvaluation(insn)) return fail();
      const target = this.writeTargetOf(insn);
      if (insn.defs.includes(t)) {
        const before = this.env.get(insn.a);
        const produced = this.interpret(insn, target);
        if (produced.statements.length > 1) return fail();
        const value = captureDefine(produced.statements, t) ?? this.capturedEnvDiff(before, insn.a);
        if (value === undefined) {
          return fail();
        }
        capture(value);
        this.env.set(t, { expression: value, pinned: false, methodSelf: this.env.get(t)?.methodSelf });
        continue;
      }
      const before = this.env.get(insn.a);
      const produced = this.interpret(insn, target);
      if (produced.statements.length > 0 || produced.pendingTable) {
        return fail();
      }
      if (this.capturedEnvDiff(before, insn.a) === undefined && insn.defs.length > 0) {
        return fail();
      }
    }
    this.inDryRun = false;
    return true;
  }

  private capturedEnvDiff(before: Binding | undefined, register: number): Expression | undefined {
    const after = this.env.get(register);
    if (after && after !== before) {
      return after.expression;
    }
    return undefined;
  }

  private restore(savedEnv: Map<number, Binding>, savedOpen: Set<number>, savedConsumed: Set<number> | number, savedPending: PendingTable[]): void {
    this.env.clear();
    for (const [k, v] of savedEnv) {
      this.env.set(k, v);
    }
    this.openPacks.clear();
    for (const v of savedOpen) {
      this.openPacks.add(v);
    }
    if (typeof savedConsumed === "number") this.consumed.rewind(savedConsumed);
    else {
      this.consumed.clear();
      for (const v of savedConsumed) this.consumed.add(v);
    }
    this.pendingStack = savedPending;
  }

  /** Snapshot the mutable state of every pending table (the dry runs mutate
   * the shared objects in place, e.g. absorbing or flushing a table). */
  private snapshotPendings(): PendingSnapshot[] {
    return this.pendingStack.map((pending) => ({
      pending,
      fields: this.copyPendingFields(pending.fields),
      nested: [...pending.nested],
      flushed: pending.flushed,
      name: pending.name,
      elidedStore: pending.elidedStore,
    }));
  }

  private restorePendings(snapshot: PendingSnapshot[]): void {
    for (const snap of snapshot) {
      snap.pending.fields = snap.fields;
      this.restoredFieldArrays.add(snap.fields);
      snap.pending.nested = snap.nested;
      snap.pending.flushed = snap.flushed;
      snap.pending.name = snap.name;
      snap.pending.elidedStore = snap.elidedStore;
    }
  }

  private restorePhiNames(saved: ReadonlyMap<string, string>): void {
    // A family in a complete snapshot was first inserted in family order
    // and every member still has the family's current name. A regular copy
    // preserves both properties without expanding the same Set per member.
    if (this.phiFamilyWritesAreComplete) {
      this.phiNames = new Map(saved);
      return;
    }
    // Partial loop PHIs can carry distinct names. The old replay inserted
    // a whole family at its first entry and gave it the last entry's name.
    // Reproduce both facts, including order, with at most one expansion.
    const final = new Map<Set<string>, string>();
    for (const [key, name] of saved) {
      const family = this.phiFamilies.get(key);
      if (family && family.size > 1) final.set(family, name);
    }
    this.phiNames.clear();
    for (const [key, name] of saved) {
      const family = this.phiFamilies.get(key);
      if (!family || family.size <= 1) {
        this.phiNames.set(key, name);
      } else {
        const last = final.get(family);
        if (last === undefined) continue;
        for (const member of family) this.phiNames.set(member, last);
        final.delete(family);
      }
    }
  }

  private restoreValueIf(
    savedEnv: Map<number, Binding>,
    savedOpen: Set<number>,
    savedConsumed: Set<number> | number,
    savedPending: PendingTable[],
    savedPendingState: PendingSnapshot[],
    savedNames: { allocator: ReturnType<NameAllocator["checkpoint"]>; functionCount: number },
    savedScopes: Array<Set<string>>,
    savedPhiNames: Map<string, string>,
    savedDeclaredPhis: Set<string>,
  ): void {
    this.restorePhiNames(savedPhiNames);
    this.declaredPhis.clear();
    for (const key of savedDeclaredPhis) {
      this.declaredPhis.add(key);
    }
    this.restore(savedEnv, savedOpen, savedConsumed, savedPending);
    this.restorePendings(savedPendingState);
    this.allocator.restoreCheckpoint(savedNames.allocator);
    this.reconstructionNames.functions.length = savedNames.functionCount;
    this.scopeStack.length = 0;
    for (const scope of savedScopes) {
      this.scopeStack.push(new Set(scope));
    }
  }

  // ------------------------------------------------------------ table flush

  /** A nested constructor stays on the stack after its parent materializes it.
   * Offering that closed literal to a later store would swallow the store. */
  private topPending(): PendingTable | undefined {
    for (let i = this.pendingStack.length - 1; i >= 0; i--) {
      if (!this.pendingStack[i]!.flushed) return this.pendingStack[i];
    }
    return undefined;
  }

  private pendingOf(register: number): PendingTable | undefined {
    for (let i = this.pendingStack.length - 1; i >= 0; i--) {
      const pending = this.pendingStack[i]!;
      if (pending.register === register && !pending.flushed) {
        return pending;
      }
    }
    return undefined;
  }

  private copyPendingFields(fields: TableField[]): TableField[] {
    const result = fields.slice();
    if (this.deferredFieldCopies.has(fields)) this.deferredFieldCopies.add(result);
    const prefix = this.stableFieldPrefixes.get(fields);
    if (prefix !== undefined) this.stableFieldPrefixes.set(result, prefix);
    return result;
  }

  private stableFieldPrefix(fields: TableField[]): number {
    if (fields.length < 32) return 0;
    const stable = (value: Expression) => value.kind === "literal" ||
      value.kind === "function-expr" || this.fieldSnapshots.has(value);
    let index = this.stableFieldPrefixes.get(fields) ?? 0;
    for (; index < fields.length; index++) {
      const {key, value} = fields[index]!;
      if (key && !stable(key) || !stable(value)) break;
    }
    this.stableFieldPrefixes.set(fields, index);
    return index;
  }

  /** Materialize every pending table observed by `insn` (via uses or defs). */
  private flushObserved(insn: DecodedInstruction, except?: PendingTable): Statement[] {
    if (this.pendingStack.length === 0) return [];
    const statements: Statement[] = [];
    // A deferred field can invoke user code that changes a global or a shared
    // cell. Evaluate it before an instruction observes that state, even when
    // the observing instruction is a plain register copy.
    const observesCell = (insn.opcode === Opcode.GETUPVAL && this.captures.get(insn.b)?.mutable) ||
      insn.uses.some(register => this.env.get(register)?.forwardRef) ||
      // Even a primitive load writes observable state when its destination
      // is an open REF cell. Snapshot earlier field effects before that write.
      insn.defs.some(register => this.env.get(register)?.forwardRef);
    const writtenNames = new Set<string>();
    for (const register of insn.defs) {
      const name = this.env.get(register)?.name;
      if (name !== undefined) writtenNames.add(name);
    }
    const readsWritten = (value: unknown): boolean => {
      if (!value || typeof value !== "object") return false;
      const node = value as {kind?:string; name?:string};
      // A literal carries only scalar metadata, never a binding read.
      if (node.kind === "function-expr" || node.kind === "literal") return false;
      if (node.kind === "identifier") return node.name !== undefined && writtenNames.has(node.name);
      for (const child of Object.values(value)) if (readsWritten(child)) return true;
      return false;
    };
    const effect = effectOf(insn);
    const observesState = observesCell || insn.opcode === Opcode.CLOSEUPVALS ||
      effect === "call" || effect === "mutation" || effect === "metamethod" ||
      effect === "table-read" || effect === "global-read";
    // Only inspect operands if they can change the snapshot decision. The
    // actual snapshots still use writtenNames, even for effectful opcodes.
    if (observesState || writtenNames.size > 0 && this.pendingStack.some(t => {
      if (t.flushed) return false;
      for (let i = this.stableFieldPrefix(t.fields); i < t.fields.length; i++) {
        const f = t.fields[i]!;
        if (readsWritten(f.value) || readsWritten(f.key)) return true;
      }
      return false;
    })) {
      let cells: Set<string> | undefined;
      const isCell = (name: string) => {
        if (!cells) {
          cells = new Set<string>();
          for (const binding of this.env.values()) if (binding.name && binding.forwardRef) cells.add(binding.name);
          for (const [index, binding] of this.captures) if (binding.mutable) cells.add(this.upvalueName(index));
        }
        return cells.has(name);
      };
      // Constructor fields are writes at their bytecode position. Delaying
      // their reads/calls until the literal is flushed can snapshot state
      // AFTER a callback mutates it. Materialize scalar field expressions,
      // keeping the constructor open for a later SETLIST multret tail.
      for (const pending of [...this.pendingStack]) {
        if (pending.flushed) continue;
        // A completed open tail cannot be snapshotted into one local. Commit
        // its entire constructor before another effect can observe its call.
        const literalList = this.isLiteralList(pending.fields);
        const fields = pending.fields;
        const prefix = literalList ? fields.length : this.stableFieldPrefix(fields);
        let pack = false;
        for (let i = prefix; i < fields.length && !pack; i++) {
          const field = fields[i]!;
          pack = !!field.list && isPackish(field.value);
        }
        if (pack && !this.hasFutureSetList(pending, insn.pc)) {
          statements.push(...this.flushPending(pending));
          continue;
        }
        // Hundreds of deferred fields retain hundreds of snapshot locals until
        // one huge literal. Commit bounded batches before the next effect, but
        // keep SETLIST constructors open: an open pack cannot become one value.
        if (pending.fields.length >= 32 && pending !== except && !this.hasFutureSetList(pending, insn.pc)) {
          statements.push(...this.flushPending(pending));
          continue;
        }
        if (literalList) continue;
        const snapshot = (value: Expression): Expression => {
          // Identifier syntax alone does not make a read immutable. User
          // code can write a REF cell without an explicit register definition
          // in this function, even after CLOSEUPVALS detaches that register.
          // A bare GETGLOBAL or one-component GETIMPORT can invoke the
          // environment's __index. It is not an immutable lexical read.
          const globalRead = value.kind === "identifier" && this.deferredGlobalReads.has(value);
          if (value.kind === "literal" || value.kind === "function-expr" ||
              (value.kind === "identifier" && !globalRead && !writtenNames.has(value.name) && !isCell(value.name))) return value;
          const name = this.allocator.reserve("field");
          this.declareInScope(name);
          statements.push({kind: "local", names: [name], values: [singleValue(value)],
            ...(globalRead ? {preserveEvaluationOrder: true} : {})});
          // This private local is never installed in a register or capture
          // binding; the resulting node cannot observe any later VM write.
          const read = ident(name);
          this.fieldSnapshots.add(read);
          return read;
        };
        // Clone a restored array before editing it. Fresh arrays belong only
        // to this pending table (checkpoints saved their own shallow copy).
        const edited = this.restoredFieldArrays.has(fields) ? this.copyPendingFields(fields) : fields;
        if (prefix) this.deferredFieldCopies.add(edited);
        if (this.fieldKeyIndexes.delete(edited)) this.editedFieldIndexes.add(edited);
        for (let i = prefix; i < edited.length; i++) {
          const field = edited[i]!;
          // An open list tail keeps its multiple-value adjustment.
          if (field.list && isPackish(field.value)) continue;
          edited[i] = field.key ? {...field, key: snapshot(field.key), value: snapshot(field.value)} :
            {...field, value: snapshot(field.value)};
        }
        pending.fields = edited;
      }
    }
    const observed: PendingTable[] = [];
    const openEnd = insn.opcode === Opcode.SETLIST && insn.c === 0
      ? Math.min(...[...this.openPacks].filter(register => register >= insn.b), this.proto.maxStackSize)
      : -1;
    for (const pending of this.pendingStack) {
      if (pending !== except && (insn.defs.includes(pending.register) || insn.uses.includes(pending.register) ||
          (pending.register >= insn.b && pending.register < openEnd))) {
        observed.push(pending);
      }
    }
    for (const pending of observed) {
      if (!pending.flushed) {
        statements.push(...this.flushPending(pending));
      }
    }
    return statements;
  }

  /** A copied table may survive as scratch for JUMPIF/JUMPIFNOT only.
   * Prove every path stops reading it before it can observe table identity. */
  private openListTruthCopy(copy: DecodedInstruction, home: number,
    permitsFastCall: (i: DecodedInstruction) => boolean = () => false): boolean {
    const cfg=this.ir.cfg, reg=copy.a;
    if(this.referenceCaptureCanReach(reg,copy.pc)&&!this.noOpenCellsAtPrep(home,copy.pc,reg))return false;
    const todo:Array<[number,number]>=[[home,copy.pc+copy.width]], seen=new Set<string>();
    let budget=96;
    while(todo.length){
      const [id,from]=todo.pop()!, key=`${id}:${from}`;
      if(seen.has(key))continue;
      seen.add(key);
      const block=cfg.blocks[id]!;
      let killed=false;
      for(const i of block.instructions){
        if(i.pc<from)continue;
        if(--budget<0||isFastCall(i.opcode)&&!permitsFastCall(i)||i.opcode===Opcode.FINCONSTRUCT||
          i.opcode===Opcode.NATIVECALL||i.opcode===Opcode.BREAK||
          i.opcode===Opcode.CLOSEUPVALS&&i.a<=reg)return false;
        if(i.uses.includes(reg)&&i.opcode!==Opcode.JUMPIF&&i.opcode!==Opcode.JUMPIFNOT)return false;
        const open=i.call?.argumentCount==="multret"?i.a+1:
          i.opcode===Opcode.RETURN&&i.b===0?i.a:i.opcode===Opcode.SETLIST&&i.c===0?i.b:undefined;
        if(open!==undefined&&open<=reg&&
          ((this.openTails??=openTailsAt(this.proto.instructions)).get(i.pc)??Infinity)>reg)return false;
        if(i.defs.includes(reg)&&i.jumpTarget===undefined&&i.call?.resultCount!=="multret"&&
          !(i.opcode===Opcode.GETVARARGS&&i.b===0)){
          killed=true;break;
        }
      }
      if(!killed)for(const next of block.successors)todo.push([next,cfg.blocks[next]!.startPc]);
    }
    return true;
  }

  /** An already materialized empty table in a simple diamond can be
   * replaced by the arm's completed list only when no operation has
   * observed the original identity, on either path. */
  private completePrivateOpenList(
    sink: DecodedInstruction, fields: TableField[], pending: PendingTable | undefined, statements: Statement[],
  ): boolean {
    const start = sink.aux ?? 1;
    if (sink.c !== 0 || start < 1) return false;
    // The regular pending constructor already keeps an ordinary contiguous
    // prefix and its open tail in one literal.
    if (pending?.register === sink.a && pending.fields.length === start - 1 &&
        pending.fields.every((field, index) => field.list && field.key?.kind === "literal" &&
          field.key.value === index + 1)) return false;
    const {cfg, ssa, dominators} = this.ir;
    const home = cfg.blockOfPc.get(sink.pc);
    if (home === undefined) return false;
    if (start === 1) {
      // A first fill on a join edge may restore the common binding.
      // Leave observations and other work after the fill to the existing
      // choice of owner; moving that storage can change emitted aliases.
      const block = cfg.blocks[home]!;
      if (block.successors.length !== 1 || block.instructions.some(op => op.pc > sink.pc &&
          op.opcode !== Opcode.JUMP && op.opcode !== Opcode.NOP)) return false;
    }
    const value = ssaUseAt(ssa, home, sink.pc, sink.a);
    const reaching = value === undefined ? undefined : ssa.values[value];
    const allocation = reaching?.instruction;
    const noOpenCell = (op: DecodedInstruction, block: number) =>
      !this.referenceCaptureCanReach(sink.a, op.pc) || this.noOpenCellsAtPrep(block, op.pc, sink.a, true);
    let joined: {join: number; entries: DecodedInstruction[]} | undefined;
    if (reaching?.op.kind === "phi" && !allocation) {
      const entries: DecodedInstruction[] = [];
      for (const operand of reaching.op.operands) {
        const incoming = ssa.values[operand.value];
        const make = incoming?.instruction;
        if (!make || incoming.block !== operand.pred || !noOpenCell(make, operand.pred)) return false;
        entries.push(make);
      }
      joined = {join: reaching.block, entries};
    } else {
      const origin = allocation && cfg.blockOfPc.get(allocation.pc);
      if (!allocation || origin === undefined || !noOpenCell(allocation, origin)) return false;
    }
    if (!noOpenCell(sink, home) ||
        !provesPrivateOpenListSuffix(sink, allocation, start + fields.length - 1, cfg, dominators, joined)) return false;
    if (allocation && pending?.register === sink.a && !pending.flushed && pending.startPc === allocation.pc) {
      statements.push(...this.flushPending(pending));
    }
    const owner = this.env.get(sink.a);
    if (!owner?.name || !owner.pinned || owner.alias || owner.forwardRef || !this.isDeclaredInScope(owner.name)) return false;
    // Retain all prefix slots, including holes, and give the tail its true list
    // context rather than a keyed field's single-result context. A contiguous
    // constructor also preserves the original array sizing for sparse length.
    const table = ident(owner.name);
    const prefix = Array.from({length: start - 1}, (_, index): TableField => {
      const key = lit(index + 1);
      return {list: true, key, value: {kind: "index", table, key}};
    });
    const values = fields.map((field, i) => i === fields.length - 1 ? field :
      {...field, value: singleValue(field.value)});
    statements.push({kind: "assign", targets: [table], values: [
      {kind: "table", fields: normalizeArrayFields([...prefix, ...values])},
    ]});
    return true;
  }

  private privateOpenListOwner(sink: DecodedInstruction, keyed?:DecodedInstruction): string | undefined {
    const prefix=(sink.aux??1)-1;
    if (sink.c !== 0 || prefix < 0 || prefix > 24 || sink.b <= sink.a) return undefined;
    const owner = this.env.get(sink.a);
    if (!owner?.name || !owner.pinned || owner.alias || owner.forwardRef || !this.isDeclaredInScope(owner.name)) return undefined;
    const cfg=this.ir.cfg, home=cfg.blockOfPc.get(sink.pc);
    const id=home===undefined?undefined:ssaUseAt(this.ir.ssa, home, sink.pc, sink.a);
    const value=id===undefined?undefined:this.ir.ssa.values[id];
    // A prior closure in a reused register is harmless only if the
    // original CLOSEUPVALS has already detached every reaching cell.
    if (!value || home === undefined || (this.referenceCaptureCanReach(sink.a, sink.pc) &&
        !this.noOpenCellsAtPrep(home, sink.pc, sink.a))) return undefined;
    const alloc=value.instruction;
    const guard=cfg.blocks[value.block]!;
    const observes=(i:DecodedInstruction)=>i.uses.includes(sink.a)||i.defs.includes(sink.a)||
      (i.call?.argumentCount==="multret" && i.a<sink.a) ||
      (i.call?.resultCount==="multret" && i.a<=sink.a) ||
      (i.opcode===Opcode.GETVARARGS && i.b===0 && i.a<=sink.a) ||
      (i.opcode===Opcode.SETLIST && i.c===0 && i.b<=sink.a);
    // A plain diamond uses the symmetric proof below; the per-fill
    // extension must not bypass an observation in either of its arms.
    const simpleArms=guard.successors.map(id=>cfg.blocks[id]!);
    const simpleDiamond=!prefix&&!keyed&&simpleArms.length===2&&simpleArms.some(b=>b.id===home)&&
      simpleArms.every(b=>!b.unreachable&&b.predecessors.length===1&&b.predecessors[0]===guard.id&&
        b.successors.length===1&&b.successors[0]===simpleArms[0]!.successors[0]);
    // A select-vararg fast path accesses the original varargs and the
    // explicit index, not the fresh table below its call frame. Require
    // its exact fallback and the same keyed consumer on either path.
    const privateSelectPacket=(i:DecodedInstruction):boolean=>{
      if(keyed?.opcode!==Opcode.SETTABLEKS||i.opcode!==Opcode.FASTCALL1||
        i.a!==BuiltinFunction.SELECT_VARARG||i.jumpTarget===undefined)return false;
      const at=this.proto.instructions.indexOf(i);
      const [callee,args,call]=this.proto.instructions.slice(at+1,at+4);
      if(callee?.opcode!==Opcode.GETUPVAL||args?.opcode!==Opcode.GETVARARGS||args.b!==0||
        call?.opcode!==Opcode.CALL||call.b!==0||call.c!==2||callee.a!==call.a||call.a!==keyed.a||
        call.a<=sink.a||i.b!==call.a+1||args.a!==call.a+2||
        i.jumpTarget!==call.pc+call.width)return false;
      // The fast path and the fallback arrive at the same continuation.
      // Layout can leave an inert jump adapter between it and the store.
      let pc=i.jumpTarget;
      for(let n=0;n<8;n++){
        if(pc===keyed.pc)return true;
        const step=this.proto.instructions.find(op=>op.pc===pc);
        if(step?.opcode===Opcode.JUMP&&step.jumpTarget!==undefined)pc=step.jumpTarget;
        else if(step?.opcode===Opcode.NOP)pc+=step.width;
        else return false; // may read the table or modify/consume the call frame
      }
      return false;
    };
    // Scratch guards can split the two fills into more than a diamond.
    // Replacing the source local here is safe only when *every* incoming
    // path to this fill still holds the same, empty and unseen allocation.
    const privateAllocation=(i:DecodedInstruction|undefined,blockId:number):i is DecodedInstruction=>
      i?.opcode===Opcode.NEWTABLE&&i.a===sink.a&&
      (!this.referenceCaptureCanReach(sink.a,i.pc)||this.noOpenCellsAtPrep(blockId,i.pc,sink.a));
    const prefixPhi=prefix&&!alloc&&guard.predecessors.length===2
      ? this.ir.ssa.phis.get(guard.id)?.find(p=>p.value===id&&p.register===sink.a) : undefined;
    let firstAllocation:DecodedInstruction|undefined;
    const canStartAtJoin=prefixPhi?.operands.length===2&&prefixPhi.operands.every(arm=>{
      const lane=cfg.blocks[arm.pred]!, incoming=this.ir.ssa.values[arm.value], make=incoming?.instruction;
      if(incoming?.block!==lane.id||lane.unreachable||lane.successors.length!==1||lane.successors[0]!==guard.id||
        !privateAllocation(make,lane.id)||make.b!==0||
        (firstAllocation&&(make.rawWord!==firstAllocation.rawWord||make.aux!==firstAllocation.aux))||
        lane.instructions.some(i=>i.pc>make.pc&&(observes(i)||i.opcode===Opcode.CLOSEUPVALS&&i.a<=sink.a)))return false;
      firstAllocation=make;
      return true;
    });
    // A prefixed list may allocate independently on the two sides of a
    // pure layout fork; both are empty and private at their common phi.
    if(!simpleDiamond&&(privateAllocation(alloc,guard.id)||canStartAtJoin)&&home!==guard.id&&
      this.ir.dominators.dominates(guard.id,home)){
      const checking=new Set<number>(), proved=new Set<number>();
      // The adjacent keyed-write/vararg packet may cross several small
      // diamonds while its table is still private. Give that packet more
      // block visits, but keep the instruction cap and every ownership,
      // alias and effect check below.
      const blockBudget = prefix ? 64 : keyed ? 24 : 12;
      let instructions=0, prefixOwner:DecodedInstruction|undefined;
      const privatePath=(id:number):boolean=>{
        if(proved.has(id))return true;
        const b=cfg.blocks[id]!;
        if(checking.has(id)||checking.size+proved.size>=blockBudget||b.unreachable||
          !this.ir.dominators.dominates(guard.id,id))return false;
        checking.add(id);
        for(const i of b.instructions){
          if(id===guard.id&&alloc&&i.pc<=alloc.pc)continue;
          if(id===home&&i.pc>=sink.pc)break;
          if(++instructions>(prefix?384:100)||isFastCall(i.opcode)&&!privateSelectPacket(i)||
            i.opcode===Opcode.CLOSEUPVALS&&i.a<=sink.a)return false;
          if(i===keyed)continue;
          if(prefix&&i.opcode===Opcode.SETLIST&&i.a===sink.a&&i.b>sink.a&&i.aux===1&&i.c===prefix+1&&
            this.ir.dominators.dominates(id,home)){
            if(prefixOwner&&i!==prefixOwner)return false;
            prefixOwner=i;
            continue;
          }
          if(observes(i)&&!(i.opcode===Opcode.MOVE&&i.b===sink.a&&i.a!==sink.a&&this.openListTruthCopy(i,id,privateSelectPacket)))
            return false;
        }
        if(id!==guard.id){
          const prev=b.predecessors.filter(from=>!cfg.blocks[from]!.unreachable);
          if(!prev.length||!prev.every(privatePath))return false;
        }
        checking.delete(id);proved.add(id);
        return true;
      };
      if(privatePath(home)&&proved.has(guard.id)&&(!prefix||prefixOwner))return owner.name;
    }
    if (prefix||keyed) return undefined;
    if (guard.successors.length!==2 || !guard.successors.includes(home)) return undefined;
    if (alloc) {
      if (alloc.opcode !== Opcode.NEWTABLE || alloc.a !== sink.a ||
          guard.instructions.some(i => i.pc > alloc.pc && observes(i))) return undefined;
    } else {
      // At an earlier diamond either lane may allocate the same private
      // empty table. Walk the actual reaching definitions rather than
      // assuming the phi's existing rendered name owns arbitrary tables.
      const phi = this.ir.ssa.phis.get(guard.id)?.find(p => p.value === id && p.register === sink.a);
      if (phi?.operands.length !== 2 || guard.predecessors.length !== 2 ||
          guard.instructions.some(observes)) return undefined;
      let first: DecodedInstruction | undefined;
      for (const arm of phi.operands) {
        const lane = cfg.blocks[arm.pred]!, incoming = this.ir.ssa.values[arm.value];
        const make = incoming?.instruction;
        if (lane.unreachable || lane.successors.length !== 1 || lane.successors[0] !== guard.id ||
            incoming?.block !== lane.id || make?.opcode !== Opcode.NEWTABLE || make.a !== sink.a ||
            (first && (make.rawWord !== first.rawWord || make.aux !== first.aux)) ||
            lane.instructions.some(i => i.pc > make.pc && observes(i))) return undefined;
        first = make;
      }
    }
    const arms=guard.successors.map(id=>cfg.blocks[id]!);
    if(arms.some(b=>b.unreachable || b.predecessors.length!==1 || b.predecessors[0]!==guard.id ||
        b.successors.length!==1 || b.successors[0]!==arms[0]!.successors[0]))return undefined;
    for(const b of arms){
      const found=b.instructions.findIndex(observes), consumer=b.instructions[found];
      // Unrelated writes can follow the completed constructor on its own
      // route. A subsequent observation of this table is not part of this proof.
      if(consumer?.opcode!==Opcode.SETLIST || consumer.a!==sink.a || consumer.c!==0 ||
         consumer.aux!==1 || consumer.b<=sink.a ||
         b.instructions.slice(found+1).some(observes))return undefined;
      if(b.id===home && consumer!==sink)return undefined;
    }
    return owner.name;
  }

  private hasFutureSetList(pending: PendingTable, fromPc: number, openOnly = false): boolean {
    let id = this.ir.cfg.blockOfPc.get(fromPc);
    const seen = new Set<number>();
    let first = true;
    while (id !== undefined && !seen.has(id)) {
      seen.add(id);
      const basic = this.ir.cfg.blocks[id]!;
      for (let i = first ? firstInstructionAtOrAfter(basic.instructions, fromPc) : 0; i < basic.instructions.length; i++) {
        const insn = basic.instructions[i]!;
        if (insn.opcode === Opcode.SETLIST && insn.a === pending.register && (!openOnly || insn.c === 0)) return true;
        if (insn.defs.includes(pending.register)) return false;
      }
      first = false;
      const next: number | undefined = basic.successors.length === 1 ? basic.successors[0] : undefined;
      id = next !== undefined && this.ir.cfg.blocks[next]!.predecessors.filter(pred =>
        !this.ir.cfg.blocks[pred]!.unreachable).length === 1 ? next : undefined;
    }
    return false;
  }

  private readonly openRecordLanes = new Map<number, ReadonlySet<number> | undefined>();
  private readonly openVarargRecordSinks = new Set<number>();

  /** Scalar selections can appear both in record keys and in the initial
   * array values. When all stores address a private fresh table, preserve
   * that one construction through the common open SETLIST. No operation
   * before the sink may escape or otherwise observe that table. */
  private readonly peerOpenRecordLanes = new Map<number, ReadonlySet<number> | undefined>();
  private openRecordConstruction(table: PendingTable): ReadonlySet<number> | undefined {
    return this.privateOpenRecordConstruction(table)??this.peerOpenRecordConstruction(table);
  }

  private privateOpenRecordConstruction(table: PendingTable): ReadonlySet<number> | undefined {
    if (this.openRecordLanes.has(table.startPc)) return this.openRecordLanes.get(table.startPc);
    this.openRecordLanes.set(table.startPc, undefined);
    const reg=table.register,cfg=this.ir.cfg,originId=cfg.blockOfPc.get(table.startPc);
    if(originId===undefined)return;
    const origin=cfg.blocks[originId]!;
    const allocation=origin.instructions.find(i=>i.pc===table.startPc);
    if(allocation?.opcode!==Opcode.NEWTABLE||!allocation.b||origin.successors.length!==2||
       this.referenceCaptureCanReach(reg,allocation.pc)&&!this.noOpenCellsAtPrep(originId,allocation.pc,reg))return;
    const scalar=(id:number|undefined,strings:boolean,seen=new Set<number>()):boolean=>{
      if(id===undefined||seen.has(id)||seen.size>=8)return false;
      const op=this.ir.ssa.values[id]?.op;
      if(op?.kind==="constant"){
        const c=this.proto.constants[op.constantIndex];
        return c?.kind==="string" || !strings&&
          (c?.kind==="number"||c?.kind==="integer"||c?.kind==="boolean"||c?.kind==="nil");
      }
      if(op?.kind==="immediate")return !strings;
      const next=new Set(seen); next.add(id);
      if(op?.kind==="move")return scalar(op.source,strings,next);
      return op?.kind==="phi"&&op.operands.length>=2&&op.operands.length<=4&&
        op.operands.every(x=>x.pred>=0&&scalar(x.value,strings,next));
    };
    const blocks=new Set<number>(),stores=new Set<number>(), pending=[originId];
    const recordWrites: Array<{block:number;pc:number;scalar:boolean}> = [];
    let sink:number|undefined, instructions=0, backwards=false, varargSink:DecodedInstruction|undefined;
    // Wider proofs are only useful for one exact keyed write directly
    // before an open vararg fill. Keep the old search bound for other
    // constructors, and still prove a private acyclic allocation path.
    let wideKeyed: boolean | undefined;
    const canSearchWider = (): boolean => wideKeyed ??= this.proto.instructions.length <= 2048 &&
      this.proto.instructions.some((fill,n,ops) => {
        const producer = ops[n-1], store = ops[n-2];
        return fill.opcode===Opcode.SETLIST && fill.a===reg && fill.c===0 && fill.aux===1 &&
          producer?.opcode===Opcode.GETVARARGS && producer.b===0 && producer.a===fill.b &&
          store?.opcode===Opcode.SETTABLE && store.b===reg && store.a!==reg && store.c!==reg &&
          store.pc+store.width===producer.pc && producer.pc+producer.width===fill.pc;
      });
    while(pending.length){
      const id=pending.pop()!;
      if(blocks.has(id))continue;
      if(blocks.size>=24 || blocks.size>=10 && !canSearchWider())return;
      const b=cfg.blocks[id]!;
      if(b.unreachable||!this.ir.dominators.dominates(originId,id))return;
      blocks.add(id);
      let foundSink=false;
      for(let n=0;n<b.instructions.length;n++){
        const i=b.instructions[n]!;
        if(id===originId&&i.pc<=table.startPc)continue;
        if(++instructions>150 || instructions>85 && !canSearchWider())return;
        if(i.opcode===Opcode.SETLIST&&i.a===reg){
          const producer=b.instructions[n-1];
          const vararg=producer?.opcode===Opcode.GETVARARGS&&producer.b===0;
          if(i.c!==0||i.aux!==1||i.b<=reg||!vararg&&producer?.call?.resultCount!=="multret"||
             !producer||producer.a<i.b||sink!==undefined&&sink!==id)return;
          if(vararg){
            // A dynamic key can throw. Require the write immediately
            // before the inert vararg producer; otherwise sinking it into
            // the literal could move its failure past intervening work.
            if(producer.a!==i.b||b.instructions[n-2]?.opcode!==Opcode.SETTABLE)return;
            varargSink=i;
          }else{
            const after=b.instructions.slice(n+1).find(x=>x.uses.includes(reg)||x.defs.includes(reg));
            if (!after || after.defs.includes(reg) || [Opcode.SETTABLE,Opcode.SETTABLEKS,Opcode.SETTABLEN,
              Opcode.SETUDATAKS,Opcode.SETLIST].includes(after.opcode)) return;
          }
          sink=id; foundSink=true; break;
        }
        if(i.defs.includes(reg)||i.call?.argumentCount==="multret"&&i.a<reg||
           i.call?.resultCount==="multret"&&i.a<=reg||i.opcode===Opcode.GETVARARGS&&i.b===0&&i.a<=reg||
           i.opcode===Opcode.SETLIST&&i.c===0&&i.b<=reg) return;
        if(!i.uses.includes(reg))continue;
        if(i.opcode!==Opcode.SETTABLE||i.b!==reg||i.a===reg||i.c===reg)return;
        recordWrites.push({block:id,pc:i.pc,scalar:scalar(ssaUseAt(this.ir.ssa, id, i.pc, i.a),false)&&
          scalar(ssaUseAt(this.ir.ssa, id, i.pc, i.c),true)});
        stores.add(id);
      }
      if(foundSink)continue;
      if(!b.successors.length)return;
      backwards ||= b.successors.some(to=>cfg.blocks[to]!.startPc<=b.startPc);
      if(b.successors.length===2&&
        ![Opcode.JUMPIF,Opcode.JUMPIFNOT].includes(b.instructions.at(-1)!.opcode))return;
      pending.push(...b.successors);
    }
    if(sink===undefined||!this.ir.postDominators.postDominates(sink,originId))return;
    // Some mixed constructors compute a key along different branches,
    // then write exactly one shared field before appending varargs. The
    // private table is not needed by any branch while computing that key.
    const privateVararg=varargSink!==undefined&&recordWrites.length===1&&recordWrites[0]!.block===sink&&
      recordWrites[0]!.pc===varargSink.pc-2;
    if((blocks.size>10||instructions>85)&&!privateVararg)return;
    if(!privateVararg&&(backwards||varargSink||stores.size<2||recordWrites.some(write=>!write.scalar)))return;
    if(privateVararg&&backwards){
      // A shuffled edge may go back in PC order without forming a loop.
      // Before moving a private allocation, verify the actual strict DAG
      // that ends at SETLIST; never elide a repeated construction.
      const incoming=new Map([...blocks].map(id=>[id,0]));
      for(const id of blocks)if(id!==sink)
        for(const dest of cfg.blocks[id]!.successors)incoming.set(dest,(incoming.get(dest)??0)+1);
      const ready=[...incoming].flatMap(([id,n])=>n===0?[id]:[]);
      let visited=0;
      while(ready.length){
        const id=ready.pop()!;visited++;
        if(id===sink)continue;
        for(const dest of cfg.blocks[id]!.successors){
          const n=incoming.get(dest)!-1;
          if(n===0)ready.push(dest);
          incoming.set(dest,n);
        }
      }
      if(visited!==blocks.size)return;
    }
    for(const id of blocks){
      const b=cfg.blocks[id]!;
      if(id!==originId&&b.predecessors.some(from=>!cfg.blocks[from]!.unreachable&&!blocks.has(from)))return;
      if(!privateVararg&&!this.ir.dominators.dominates(id,sink)&&
          (stores.has(id)||b.instructions.some(i=>![Opcode.LOADN,Opcode.LOADK,Opcode.LOADKX,Opcode.LOADB,
            Opcode.LOADNIL,Opcode.MOVE,Opcode.NOP,Opcode.JUMP].includes(i.opcode))))return;
    }
    if(privateVararg)this.openVarargRecordSinks.add(varargSink!.pc);
    blocks.delete(sink);
    this.openRecordLanes.set(table.startPc,blocks);
    return blocks;
  }

  private peerOpenRecordConstruction(table: PendingTable): ReadonlySet<number> | undefined {
    if (this.peerOpenRecordLanes.has(table.startPc)) return this.peerOpenRecordLanes.get(table.startPc);
    this.peerOpenRecordLanes.set(table.startPc, undefined);
    const reg=table.register,cfg=this.ir.cfg,originId=cfg.blockOfPc.get(table.startPc);
    if(originId===undefined)return;
    const origin=cfg.blocks[originId]!;
    const allocation=origin.instructions.find(i=>i.pc===table.startPc);
    if(allocation?.opcode!==Opcode.NEWTABLE||!allocation.b||origin.successors.length!==2||
       this.referenceCaptureCanReach(reg,allocation.pc)&&!this.noOpenCellsAtPrep(originId,allocation.pc,reg))return;
    const scalar=(id:number|undefined,strings:boolean,seen=new Set<number>()):boolean=>{
      if(id===undefined||seen.has(id)||seen.size>=8)return false;
      const op=this.ir.ssa.values[id]?.op;
      if(op?.kind==="constant"){
        const c=this.proto.constants[op.constantIndex];
        return c?.kind==="string" || !strings&&
          (c?.kind==="number"||c?.kind==="integer"||c?.kind==="boolean"||c?.kind==="nil");
      }
      if(op?.kind==="immediate")return !strings;
      const next=new Set(seen); next.add(id);
      if(op?.kind==="move")return scalar(op.source,strings,next);
      return op?.kind==="phi"&&op.operands.length>=2&&op.operands.length<=4&&
        op.operands.every(x=>x.pred>=0&&scalar(x.value,strings,next));
    };
    const blocks=new Set<number>(),stores=new Set<number>(), pending=[originId];
    let sink:number|undefined, instructions=0, varargTail=false, nonScalarStore=false;
    while(pending.length){
      const id=pending.pop()!;
      if(blocks.has(id))continue;
      if(blocks.size>=10)return;
      const b=cfg.blocks[id]!;
      if(b.unreachable||!this.ir.dominators.dominates(originId,id))return;
      blocks.add(id);
      let foundSink=false;
      for(let n=0;n<b.instructions.length;n++){
        const i=b.instructions[n]!;
        if(id===originId&&i.pc<=table.startPc)continue;
        if(++instructions>85)return;
        if(i.opcode===Opcode.SETLIST&&i.a===reg){
          const producer=b.instructions[n-1];
          const vararg=producer?.opcode===Opcode.GETVARARGS&&producer.b===0&&producer.a===i.b;
          if(i.c!==0||i.aux!==1||i.b<=reg||
             (!vararg&&(producer?.call?.resultCount!=="multret"||producer.a<i.b))||
             sink!==undefined&&sink!==id)return;
          const after=b.instructions.slice(n+1).find(x=>x.uses.includes(reg)||x.defs.includes(reg));
          if (!after || after.defs.includes(reg) || [Opcode.SETTABLE,Opcode.SETTABLEKS,Opcode.SETTABLEN,
            Opcode.SETUDATAKS,Opcode.SETLIST].includes(after.opcode)) return;
          if(vararg&&(after!==b.instructions[n+1]||after.opcode!==Opcode.RETURN||after.a!==reg||after.b!==2))return;
          sink=id; varargTail=vararg; foundSink=true; break;
        }
        if(i.defs.includes(reg)||i.call?.argumentCount==="multret"&&i.a<reg||
           i.call?.resultCount==="multret"&&i.a<=reg||i.opcode===Opcode.GETVARARGS&&i.b===0&&i.a<=reg||
           i.opcode===Opcode.SETLIST&&i.c===0&&i.b<=reg) return;
        if(!i.uses.includes(reg))continue;
        if(i.opcode!==Opcode.SETTABLE||i.b!==reg||i.a===reg||i.c===reg)return;
        if(!scalar(ssaUseAt(this.ir.ssa, id, i.pc, i.a),false)||
           !scalar(ssaUseAt(this.ir.ssa, id, i.pc, i.c),true))nonScalarStore=true;
        stores.add(id);
      }
      if(foundSink)continue;
      if(!b.successors.length||b.successors.some(to=>cfg.blocks[to]!.startPc<=b.startPc))return;
      if(b.successors.length===2&&
        ![Opcode.JUMPIF,Opcode.JUMPIFNOT].includes(b.instructions.at(-1)!.opcode))return;
      pending.push(...b.successors);
    }
    if(sink===undefined||!this.ir.postDominators.postDominates(sink,originId))return;
    // For a vararg constructor, ordinary calls/reads can produce the
    // keyed fields on either branch while the table stays private and empty.
    // Only the common sink may actually add fields in this case.
    if(varargTail ? stores.size!==1||!stores.has(sink) : stores.size<2||nonScalarStore)return;
    for(const id of blocks){
      const b=cfg.blocks[id]!;
      if(id!==originId&&b.predecessors.some(from=>!cfg.blocks[from]!.unreachable&&!blocks.has(from)))return;
      if(!this.ir.dominators.dominates(id,sink)&&
          (stores.has(id)||!varargTail&&b.instructions.some(i=>![Opcode.LOADN,Opcode.LOADK,Opcode.LOADKX,Opcode.LOADB,
            Opcode.LOADNIL,Opcode.MOVE,Opcode.NOP,Opcode.JUMP].includes(i.opcode))))return;
    }
    blocks.delete(sink);
    this.peerOpenRecordLanes.set(table.startPc,blocks);
    return blocks;
  }

  /** A skipped scalar load can split a mixed record/list constructor before
   * its last open CALL. Carry inert fields to the single common SETLIST. */
  private carriesOpenListAcrossGuard(table: PendingTable, basic: BasicBlock): boolean {
    if (!table.nested.length && this.openRecordConstruction(table)?.has(basic.id)) return true;
    if (table.nested.length || table.fields.some(field => field.value.kind !== "literal" ||
        (field.key && field.key.kind !== "literal"))) return false;
    const origin = this.ir.cfg.blockOfPc.get(table.startPc);
    const guard = this.ir.cfg.blocks[origin ?? -1];
    if (!guard || guard.successors.length !== 2 || guard.instructions.at(-1)?.uses.includes(table.register)) return false;
    for (const armId of guard.successors) {
      const arm = this.ir.cfg.blocks[armId]!;
      if ((basic !== guard && basic !== arm) || arm === guard || arm.predecessors.length !== 1 ||
          arm.successors.length !== 1) continue;
      const join: BasicBlock = this.ir.cfg.blocks[arm.successors[0]!]!;
      if (join === guard || join === arm || !guard.successors.includes(join.id) || join.predecessors.length !== 2) continue;
      const loadsOnly = arm.instructions.every(insn =>
        [Opcode.NOP, Opcode.JUMP, Opcode.JUMPX].includes(insn.opcode) ||
        ([Opcode.LOADK, Opcode.LOADN, Opcode.LOADB, Opcode.LOADNIL].includes(insn.opcode) && insn.a !== table.register));
      if (!loadsOnly) continue;
      const firstUse = join.instructions.find(insn => insn.uses.includes(table.register) || insn.defs.includes(table.register));
      return firstUse?.opcode === Opcode.SETLIST && firstUse.a === table.register &&
        firstUse.c === 0 && firstUse.b > table.register;
    }
    return this.carriesOpenListAcrossInertDiamond(table, basic, guard);
  }

  /** The same unobserved table can cross both arms when only independent
   * scalar values are loaded or copied. Its literal fields are invariant;
   * the open SETLIST at the exclusive join mutates that original table. */
  private carriesOpenListAcrossInertDiamond(table: PendingTable, basic: BasicBlock, guard: BasicBlock): boolean {
    const condition = guard.instructions.at(-1)?.opcode;
    if (condition !== Opcode.JUMPIF && condition !== Opcode.JUMPIFNOT) return false;
    const joinId = this.ir.postDominators.ipdom[guard.id];
    if (joinId === undefined || joinId === guard.id) return false;
    const join = this.ir.cfg.blocks[joinId];
    if (!join || join.unreachable || join.predecessors.length !== 2) return false;
    const firstUse = join.instructions.find(insn => insn.uses.includes(table.register) || insn.defs.includes(table.register));
    if (firstUse?.opcode !== Opcode.SETLIST || firstUse.a !== table.register ||
        firstUse.c !== 0 || firstUse.b <= table.register) return false;
    for (const insn of join.instructions) {
      if (insn.pc >= firstUse.pc) break;
      // Implicit open spans are not fully named by uses/defs.
      if ((insn.call?.argumentCount === "multret" && insn.a + 1 <= table.register) ||
          (insn.call?.resultCount === "multret" && insn.a <= table.register) ||
          (insn.opcode === Opcode.GETVARARGS && insn.b === 0 && insn.a <= table.register) ||
          (insn.opcode === Opcode.SETLIST && insn.c === 0 && insn.b <= table.register)) return false;
    }
    // A subsequent write would postpone flushing the open pack and could
    // append a keyed field after it (which makes the call single-valued).
    // Require a direct observation in this block to close the literal.
    const observer = join.instructions.find(insn => insn.pc > firstUse.pc &&
      (insn.uses.includes(table.register) || insn.defs.includes(table.register)));
    if (!observer || isControlOnly(observer.opcode) || observer.opcode === Opcode.SETLIST ||
        ((observer.opcode === Opcode.SETTABLE || observer.opcode === Opcode.SETTABLEKS ||
          observer.opcode === Opcode.SETTABLEN || observer.opcode === Opcode.SETUDATAKS) &&
          observer.b === table.register)) return false;
    const arms = guard.successors.map(id => this.ir.cfg.blocks[id]);
    if (arms.some(arm => !arm || arm.id === joinId || arm.predecessors.length !== 1 ||
      arm.predecessors[0] !== guard.id || arm.successors.length !== 1 || arm.successors[0] !== joinId ||
      arm.instructions.some(insn => insn.uses.includes(table.register) || insn.defs.includes(table.register) ||
        (insn.opcode !== Opcode.NOP && insn.opcode !== Opcode.JUMP && insn.opcode !== Opcode.JUMPX &&
          insn.opcode !== Opcode.LOADN && insn.opcode !== Opcode.LOADK && insn.opcode !== Opcode.LOADKX &&
          insn.opcode !== Opcode.LOADNIL && insn.opcode !== Opcode.LOADB && insn.opcode !== Opcode.MOVE)))) return false;
    return basic === guard || arms.includes(basic);
  }

  /** A named table's recorded local begins after its initializer. Some
   * constructors fill fields before that boundary. Only walk an adjacent
   * same-block packet in which the table slot is neither reused nor read
   * except as the destination of its own field writes. */
  private tableDebugBoundary(allocation: DecodedInstruction): number {
    const locals = this.proto.locals.filter(local => local.register === allocation.a &&
      local.startPc >= allocation.pc + allocation.width && local.endPc > local.startPc);
    if (!locals.length) return allocation.pc;
    const entry = locals.reduce((first, current) => current.startPc < first.startPc ? current : first).startPc;
    if (entry === allocation.pc + allocation.width) return entry;
    const id = this.ir.cfg.blockOfPc.get(allocation.pc);
    const lane = id === undefined ? undefined : this.ir.cfg.blocks[id]?.instructions;
    if (!lane || entry - allocation.pc > 40) return allocation.pc;
    let lastStoreEnd = -1;
    let hasRecordField = false;
    for (let n = firstInstructionAtOrAfter(lane, allocation.pc + allocation.width); n < lane.length; n++) {
      const i = lane[n]!;
      if (i.pc >= entry) break;
      // An ordinary call above the private table cannot consume or overwrite
      // its slot. The prior instructions have not leaked a reference to it.
      const overlapsCall = i.call && (i.a <= allocation.a ||
        i.call.argumentCount === "multret" || i.call.resultCount === "multret");
      if (i.jumpTarget !== undefined || i.defs.includes(allocation.a) || overlapsCall ||
          i.opcode === Opcode.NATIVECALL || i.opcode === Opcode.BREAK ||
          (i.capture && i.capture.type !== CaptureType.UPVAL && i.capture.source === allocation.a) ||
          (i.opcode === Opcode.GETVARARGS && i.b === 0 && i.a <= allocation.a)) return allocation.pc;
      const recordField = ((i.opcode === Opcode.SETTABLEKS || i.opcode === Opcode.SETTABLEN) &&
          i.b === allocation.a && i.a !== allocation.a) ||
        (i.opcode === Opcode.SETTABLE && i.b === allocation.a && i.a !== allocation.a && i.c !== allocation.a);
      const listField = i.opcode === Opcode.SETLIST && i.a === allocation.a && i.b > allocation.a && i.c > 0;
      if (i.uses.includes(allocation.a) && !recordField && !listField) return allocation.pc;
      if (recordField || listField) lastStoreEnd = i.pc + i.width;
      hasRecordField ||= recordField;
    }
    if (lastStoreEnd !== entry) return allocation.pc;
    if (!hasRecordField) {
      // Inlining also supplies a debug local for a table-valued parameter.
      // A short iterator setup is not proof of a source declaration: leave
      // that shape available for whole-helper recovery rather than pinning
      // it to a local named after the inlined function's parameter.
      const aliases = new Set([allocation.a]);
      for (let n = firstInstructionAtOrAfter(lane, entry); n < lane.length; n++) {
        const i = lane[n]!;
        if (i.pc > entry + 8 || i.call) break;
        if (i.opcode === Opcode.FORGPREP || i.opcode === Opcode.FORGPREP_NEXT || i.opcode === Opcode.FORGPREP_INEXT) {
          if ([i.a, i.a + 1, i.a + 2].some(reg => aliases.has(reg))) return allocation.pc;
        }
        if (i.jumpTarget !== undefined) break;
        const aliasing = i.opcode === Opcode.MOVE && aliases.has(i.b);
        for (const def of i.defs) aliases.delete(def);
        if (aliasing) aliases.add(i.a);
      }
    }
    return entry;
  }

  private instructionAt(pc: number): DecodedInstruction | undefined {
    const instructions = this.proto.instructions;
    const candidate = instructions[firstInstructionAtOrAfter(instructions, pc)];
    return candidate?.pc === pc ? candidate : undefined;
  }

  private flushPending(pending: PendingTable): Statement[] {
    pending.flushed = true;
    const prefix: Statement[] = [];
    const fields = this.finishPendingFields(pending, prefix);
    // Constructors are SSA definitions too. A table created in one branch
    // must assign the join binding, rather than disappear in a branch local.
    const definition = this.instructionAt(pending.startPc);
    const phi = definition ? this.phiBinding(pending.register, definition) : undefined;
    const name = pending.name ?? phi ?? this.bindLocal(pending.register,
      definition ? this.tableDebugBoundary(definition) : pending.startPc, pending.role);
    const assignment = phi === name && this.isDeclaredInScope(name);
    const aliases = assignment ? this.snapshotRegisterAliases(pending.register, name) : [];
    this.declareInScope(name);
    this.env.set(pending.register, { name, expression: ident(name), pinned: true });
    pending.name = name;
    // Method lifting: closures assigned to fields become method declarations
    // after the table literal (and are dropped from it).
    const lastNamedWrite = new Map<string, number>();
    let lastDynamicWrite = -1;
    fields.forEach((field, index) => {
      const key = literalFieldName(field);
      if (key !== undefined) lastNamedWrite.set(key, index);
      else if (field.key && field.key.kind !== "literal") lastDynamicWrite = index;
    });
    const liftedFields = new Set<TableField>();
    const liftedStatements: Statement[] = [];
    for (const [index, field] of fields.entries()) {
      // Moving this write after a possible overwrite would reverse the value
      // left in the table. Captured tables were already flushed by creation.
      const overwritten = lastDynamicWrite > index || (lastNamedWrite.get(field.name ?? "") ?? -1) > index;
      const lifted = overwritten ? undefined : this.tryLiftMethod(field, name);
      if (lifted) {
        liftedFields.add(field);
        liftedStatements.push(lifted);
      }
    }
    const literalFields = fields.filter((field) => !liftedFields.has(field));
    const template = definition?.opcode === Opcode.DUPTABLE ? this.proto.constants[definition.d] : undefined;
    const templateKey = template?.kind === "table" && template.keys.length === 1
      ? this.proto.constants[template.keys[0]!] : undefined;
    const arrayReservation = fixedArrayReservation(definition, literalFields);
    const normalized = normalizeArrayFields(restoreTemplateFieldOrder(literalFields, template, this.proto.constants));
    const mixedReservation = pending.elidedStore || liftedFields.size ? undefined :
      fixedMixedReservation(definition, literalFields, normalized);
    const literal: Expression = { kind: "table", fields: normalized,
      ...(definition && (template?.kind === "tableWithConstants" || template?.kind === "table" || definition.opcode === Opcode.NEWTABLE) ? {nativeTableSite:{
        ownerProtoId:this.proto.id,pc:definition.originalPc??definition.pc,register:definition.a}} : {}),
      ...(arrayReservation ? { arrayReservation } : {}),
      ...(mixedReservation ? { mixedReservation } : {}),
      ...(templateKey?.kind === "string" ? {templateKeys: [templateKey.value] as const} : {}) };
    const statements: Statement[] = [...prefix, ...aliases, assignment
      ? { kind: "assign", targets: [ident(name)], values: [literal] }
      : { kind: "local", names: [name], values: [literal] }];
    statements.push(...liftedStatements);
    this.pendingStack = this.pendingStack.filter((p) => p !== pending);
    return statements;
  }

  private nestedLiteral(pending: PendingTable, prefix: Statement[]): Expression {
    pending.flushed = true;
    const fields = this.finishPendingFields(pending, prefix);
    const definition = this.instructionAt(pending.startPc);
    const template = definition?.opcode === Opcode.DUPTABLE ? this.proto.constants[definition.d] : undefined;
    const arrayReservation = fixedArrayReservation(definition, fields);
    const normalized = normalizeArrayFields(restoreTemplateFieldOrder(fields, template, this.proto.constants));
    const mixedReservation = pending.elidedStore ? undefined : fixedMixedReservation(definition, fields, normalized);
    return { kind: "table", fields: normalized, ...(arrayReservation ? { arrayReservation } : {}),
      ...(mixedReservation ? { mixedReservation } : {}) };
  }

  private finishPendingFields(pending: PendingTable, prefix: Statement[]): TableField[] {
    // Delayed clones must not share field wrapper nodes between alternative
    // ASTs, even when the operand expressions themselves are unchanged.
    const source = this.deferredFieldCopies.has(pending.fields)
      ? pending.fields.map(field => ({...field})) : pending.fields;
    if (!pending.nested.length) return source.slice();
    const fields: TableField[] = [];
    let next = 0;
    for (const {before, child, field} of pending.nested) {
      for (; next < before; next++) fields.push(source[next]!);
      if (!child.flushed && !this.needsNamedNestedChild(child)) {
        fields.push({ ...field, value: this.nestedLiteral(child, prefix) });
      } else {
        // A child with multiple readers must keep its table identity.
        if (!child.flushed) prefix.push(...this.flushPending(child));
        fields.push({ ...field, value: ident(child.name ?? `r${child.register}`) });
      }
    }
    for (; next < source.length; next++) fields.push(source[next]!);
    return fields;
  }

  private needsNamedNestedChild(pending: PendingTable): boolean {
    let exposed = false;
    const register = pending.register;
    for (let i = this.firstInstructionAfter(pending.startPc); i < this.proto.instructions.length; i++) {
      const insn = this.proto.instructions[i]!;
      const elementWrite = (insn.opcode === Opcode.SETTABLE || insn.opcode === Opcode.SETTABLEKS ||
        insn.opcode === Opcode.SETTABLEN) && insn.b === register;
      const listWrite = insn.opcode === Opcode.SETLIST && insn.a === register;
      if (elementWrite || listWrite) {
        // Once the child is stored in its parent, a later write still uses
        // that identity. Removing the lexical local would orphan the write.
        if (exposed) return true;
        // A table used as its own value or key must have an identity even
        // before its first exposure. SETLIST can likewise include the table
        // as one of the values, rather than only as the destination.
        if (elementWrite && (insn.a === register || insn.opcode === Opcode.SETTABLE && insn.c === register) ||
            listWrite && register >= insn.b && (insn.c === 0 || register < insn.b + insn.c - 1)) return true;
      } else if (insn.uses.includes(register)) {
        if (exposed) return true;
        exposed = true;
      }
      if (insn.defs.includes(register)) break;
    }
    return false;
  }

  private tableName(pending: PendingTable): string {
    return this.env.get(pending.register)?.name ?? `r${pending.register}`;
  }

  /** Lift `table.field = <closure>` into `function table:field(...)` when the
   * closure is a method (its first parameter is used as a receiver). */
  private tryLiftMethodAssignment(insn: DecodedInstruction, fieldName: string | undefined, object: Expression): Statement | undefined {
    if (!fieldName || !isValidIdentifier(fieldName)) {
      return undefined;
    }
    // A pinned local is a real binding (and may be captured later). Keep
    // `table.field = name` so we do not clone the body.
    if (this.env.get(insn.a)?.pinned) {
      return undefined;
    }
    const record = this.closureFields.get(this.env.get(insn.a)?.name ?? "");
    if (!record || record.fieldName !== fieldName) {
      return undefined;
    }
    const fn = record.fn;
    if (fn.kind !== "function-expr" || fn.debugName !== fieldName) {
      return undefined;
    }
    const receiver = fn.params.length > 0 && firstParamIsReceiver(fn);
    const tableText = objectText(object);
    if (!tableText) {
      return undefined;
    }
    const params = receiver ? fn.params.slice(1) : fn.params;
    const body = receiver ? renameIdentifiers(fn.body, new Map([[fn.params[0]!, "self"]])) : fn.body;
    return {
      kind: "function-decl",
      local: false,
      name: `${tableText}${receiver ? ":" : "."}${fieldName}`,
      params,
      isVararg: fn.isVararg,
      body,
      closureIdentity: fn.closureIdentity,
      creationSite: fn.creationSite,
    };
  }

  private tryLiftMethod(field: TableField, tableName: string): Statement | undefined {
    if (!field.name || field.name.startsWith("__")) {
      return undefined;
    }
    // An identifier refers to an existing closure. Copying its body into a
    // method declaration changes identity when another field or local holds
    // the same function. Only an unbound function expression can be lifted.
    const fn = field.value;
    if (fn.kind !== "function-expr" || fn.debugName !== field.name) {
      return undefined;
    }
    const receiver = fn.params.length > 0 && firstParamIsReceiver(fn);
    const params = receiver ? fn.params.slice(1) : fn.params;
    const body = receiver ? renameIdentifiers(fn.body, new Map([[fn.params[0]!, "self"]])) : fn.body;
    return {
      kind: "function-decl",
      local: false,
      name: `${tableName}${receiver ? ":" : "."}${field.name}`,
      params,
      isVararg: fn.isVararg,
      body,
      closureIdentity: fn.closureIdentity,
      creationSite: fn.creationSite,
    };
  }

  // ------------------------------------------------------------- statements

  /** Recover a counted loop from a long, byte-for-byte periodic arithmetic
   * sequence within one basic block. Each scratch slot keeps its last value,
   * including slots read after the repeated region. */
  private repeatedArithmetic(basic: BasicBlock, start: number, statements: Statement[]): number {
    if (basic.instructions.length - start < 512 || this.pendingStack.length || this.openPacks.size ||
        this.proto.maxStackSize > 180) return 0;
    const region = repeatedArithmeticRegion(basic.instructions, start, this.proto, this.consumed);
    if (!region || [...region.written].some(reg => this.env.get(reg)?.forwardRef)) return 0;

    const {cycle, repeats, input, written} = region;
    const names = new Map<number, string>();
    for (const reg of written) {
      const name = this.allocator.reserve("accumulator");
      names.set(reg, name);
      this.declareInScope(name);
      statements.push({kind: "local", names: [name], values: reg === input ? [this.readRegister(reg)] : []});
    }
    const slot = (reg: number) => ident(names.get(reg)!);
    const body: Statement[] = cycle.map(insn => {
      let value: Expression;
      if (insn.opcode === Opcode.LOADN) value = lit(insn.d);
      else if (insn.opcode === Opcode.LOADK) value = this.constantExpr(insn.d);
      else value = {kind: "binary", op: binop(insn.opcode), left: slot(insn.b),
        right: insn.constantIndex === undefined ? slot(insn.c) : this.constantExpr(insn.constantIndex)};
      return {kind: "assign", targets: [slot(insn.a)], values: [value]};
    });
    statements.push({kind: "numeric-for", name: this.allocator.reserve("iteration"), start: lit(1),
      stop: lit(repeats), body: block(body)});

    const length = cycle.length * repeats;
    const final = new Map<number, DecodedInstruction>();
    for (const insn of basic.instructions.slice(start + length - cycle.length, start + length)) final.set(insn.a, insn);
    for (const [reg, insn] of final) statements.push(...this.define(reg, slot(reg), insn));
    return length;
  }

  private privateVarargRecordSuffix(basic:BasicBlock,index:number):Statement[]|undefined {
    const [store,producer,sink]=basic.instructions.slice(index,index+3);
    const keyedProducer=basic.instructions[index-1], keyedArgs=basic.instructions[index-2];
    if(!store||store.opcode!==Opcode.SETTABLE&&store.opcode!==Opcode.SETTABLEKS)return;
    const name=store.opcode===Opcode.SETTABLEKS?this.stringConstant(store.constantIndex??-1):undefined;
    if(store.opcode===Opcode.SETTABLEKS?name===undefined:
      keyedProducer?.call?.argumentCount!=="multret"||keyedProducer.call.resultCount!==1||keyedProducer.a!==store.a||
      keyedArgs?.opcode!==Opcode.GETVARARGS||keyedArgs.b!==0||keyedArgs.a<=keyedProducer.a||
      this.consumed.has(keyedArgs.pc)||this.consumed.has(keyedProducer.pc))return;
    if(producer?.opcode!==Opcode.GETVARARGS||
      producer.b!==0||sink?.opcode!==Opcode.SETLIST||sink.c!==0||sink.aux!==1||
      sink.a!==store.b||producer.a!==sink.b||store.a===sink.a||store.opcode===Opcode.SETTABLE&&store.c===sink.a||
      this.pendingStack.length||this.openPacks.size||this.consumed.has(producer.pc)||
      this.consumed.has(sink.pc)||this.terminalVarargProducers.has(producer.pc)||
      !this.isPackForwarded(producer.a,producer.pc))return;
    const owner=this.privateOpenListOwner(sink,store);
    if(!owner)return;
    const key=name===undefined?this.readRegister(store.c,store):lit(name);
    const value=singleValue(this.readRegister(store.a,store));
    const produced=this.interpret(producer);
    const fields:TableField[]=[{key,value},{list:true,value:this.readRegister(sink.b,sink)}];
    return [...produced.statements,{kind:"assign",targets:[ident(owner)],values:[{kind:"table",fields}]}];
  }

  private emitStraight(basic: BasicBlock): Statement[] {
    this.localFactories.clear();
    const statements: Statement[] = [];
    for (let index = 0; index < basic.instructions.length; index++) {
      const insn = basic.instructions[index]!;
      const repeated = this.repeatedArithmetic(basic, index, statements);
      if (repeated) { index += repeated - 1; continue; }
      if (this.consumed.has(insn.pc) || isControlOnly(insn.opcode)) {
        continue;
      }
      if(insn.opcode===Opcode.SETTABLE||insn.opcode===Opcode.SETTABLEKS){
        const suffix=this.privateVarargRecordSuffix(basic,index);
        if(suffix){statements.push(...suffix);index+=2;continue;}
      }
      if (insn.opcode === Opcode.RETURN) {
        // Unobserved constructors still allocate and evaluate their fields.
        // Commit them before the terminator: a late flush would place their
        // effects after the return and would not even be valid Luau syntax.
        for (const pending of [...this.pendingStack].reverse()) {
          if (!pending.flushed) statements.push(...this.flushPending(pending));
        }
      }
      const writeTarget = this.writeTargetOf(insn);
      if (writeTarget === undefined) {
        statements.push(...this.flushObserved(insn));
      } else if (insn.opcode === Opcode.SETLIST) {
        // SETLIST reads every element register, which may itself hold an
        // unfinished constructor. Materialize those values before taking the
        // parent snapshot, without prematurely flushing the parent itself.
        statements.push(...this.flushObserved(insn, writeTarget));
      }
      const produced = this.interpret(insn, writeTarget ?? this.topPending());
      if (produced.pendingTable) {
        this.pendingStack.push(produced.pendingTable);
      }
      statements.push(...produced.statements);
    }
    for (const pending of [...this.pendingStack].reverse()) {
      if (!pending.flushed) {
        const last = basic.instructions.at(-1);
        const next = basic.successors.length === 1 ? basic.successors[0] : undefined;
        // A physical block split does not complete a list constructor. Keep
        // its identity and prefix until the open tail on one straight path;
        // branches and real joins still commit their own constructor state.
        if (last && next !== undefined &&
            !(last.opcode === Opcode.SETLIST && last.a === pending.register && last.c === 0) &&
            this.ir.cfg.blocks[next]!.predecessors.filter(pred => !this.ir.cfg.blocks[pred]!.unreachable).length === 1 &&
            this.hasFutureSetList(pending, last.pc, true)) continue;
        if (!this.carriesOpenListAcrossGuard(pending, basic)) statements.push(...this.flushPending(pending));
      }
    }
    this.emitted.add(basic.id);
    return statements;
  }

  /** If `insn` writes into a pending table, that table; otherwise undefined. */
  private writeTargetOf(insn: DecodedInstruction): PendingTable | undefined {
    if (insn.opcode === Opcode.SETTABLEKS || insn.opcode === Opcode.SETTABLEN || insn.opcode === Opcode.SETTABLE) {
      return this.pendingOf(insn.b);
    }
    if (insn.opcode === Opcode.SETLIST) {
      return this.pendingOf(insn.a);
    }
    return undefined;
  }

  /** True while a value-if / boolean dry run is walking instructions: pending
   * tables must not be flushed (a failed walk would lose the declaration). */
  private inDryRun = false;

  private interpret(
    insn: DecodedInstruction,
    pendingTable?: PendingTable,
  ): { statements: Statement[]; pendingTable?: PendingTable } {
    const statements: Statement[] = [];
    if (pendingTable && insn.a === pendingTable.register && insn.b === pendingTable.register &&
        [Opcode.SETTABLE, Opcode.SETTABLEKS, Opcode.SETUDATAKS, Opcode.SETTABLEN].includes(insn.opcode)) {
      // A self reference needs the table's identity now. Deferring this write
      // until the constructor closes would move it after later overwrites
      // (for example, replacing a module's initial __index = module).
      statements.push(...this.flushPending(pendingTable));
      pendingTable = undefined;
    }
    // Reusing a register ends its old open-pack binding. Calls consume their
    // arguments before overwriting result registers, which can overlap a pack.
    if (insn.opcode !== Opcode.CALL && insn.opcode !== Opcode.CALLFB) {
      for (const register of insn.defs) {
        this.openPacks.delete(register);
      }
    }
    switch (insn.opcode) {
      case Opcode.LOADNIL:
        statements.push(...this.define(insn.a, lit(null), insn));
        break;
      case Opcode.LOADB:
        statements.push(...this.define(insn.a, lit(insn.b !== 0), insn));
        break;
      case Opcode.LOADN:
        statements.push(...this.define(insn.a, lit(insn.d), insn));
        break;
      case Opcode.LOADK:
      case Opcode.LOADKX:
        statements.push(...this.define(insn.a, this.constantExpr(insn.constantIndex ?? insn.d), insn));
        break;
      case Opcode.MOVE:
        statements.push(...this.handleMove(insn));
        break;
      case Opcode.GETGLOBAL:
        statements.push(...this.define(insn.a, ident(this.stringConstant(insn.aux ?? 0) ?? "global"), insn));
        break;
      case Opcode.SETGLOBAL:
        statements.push({
          kind: "assign",
          targets: [ident(this.stringConstant(insn.aux ?? 0) ?? "global")],
          values: [this.readRegister(insn.a, insn)],
        });
        break;
      case Opcode.GETUPVAL:
        statements.push(...this.define(insn.a, this.upvalueExpr(insn.b), insn,
          this.captures.get(insn.b)?.mutable !== false &&
          (this.usedOutsideBlock(insn.a, insn) || this.crossesStatementBeforeUse(insn.a, insn))));
        break;
      case Opcode.SETUPVAL:
        statements.push({
          kind: "assign",
          targets: [this.upvalueUse(ident(this.upvalueName(insn.b)), insn.b)],
          values: [this.readRegister(insn.a, insn)],
        });
        break;
      case Opcode.GETIMPORT:
        statements.push(...this.define(insn.a, this.importExpr(insn.d), insn));
        break;
      case Opcode.GETTABLE:
        statements.push(
          ...this.define(insn.a, { kind: "index", table: this.readRegister(insn.b, insn), key: this.readRegister(insn.c, insn) }, insn),
        );
        break;
      case Opcode.GETTABLEKS:
      case Opcode.GETUDATAKS: {
        const name = this.stringConstant(insn.constantIndex ?? 0);
        const object = this.readRegister(insn.b, insn);
        statements.push(
          ...this.define(
            insn.a,
            name && isValidIdentifier(name)
              ? { kind: "property", object, name }
              : { kind: "index", table: object, key: this.constantExpr(insn.constantIndex ?? 0) },
            insn,
          ),
        );
        break;
      }
      case Opcode.GETTABLEN:
        statements.push(
          ...this.define(insn.a, { kind: "index", table: this.readRegister(insn.b, insn), key: lit(insn.c + 1) }, insn),
        );
        break;
      case Opcode.SETTABLE:
        if (pendingTable && pendingTable.register === insn.b) {
          const key = this.readRegister(insn.c, insn);
          const validKey = key.kind === "literal" && key.value !== null &&
            (typeof key.value !== "number" || !Number.isNaN(key.value));
          // A fresh table rules out __newindex, not an invalid key.
          // Before a fixed mixed record/list sink the lowering can
          // materialize later fields before the record prefix is flushed.
          // Commit a potentially throwing key before that staging happens.
          // Open packs use their own table identity and arity proof.
          if (!validKey && this.hasFutureSetList(pendingTable, insn.pc) &&
              !this.hasFutureSetList(pendingTable, insn.pc, true)) {
            statements.push(...this.flushPending(pendingTable));
            statements.push({
              kind:"assign",
              targets:[{kind:"index",table:this.readRegister(insn.b,insn),key:this.readRegister(insn.c,insn)}],
              values:[this.readRegister(insn.a,insn)],
            });
            return {statements};
          }
          const nested = this.nestedChildOf(insn.a, pendingTable);
          if (nested) {
            this.removePureField(pendingTable, { key: this.readRegister(insn.c, insn), value: lit(null) });
            pendingTable.nested.push({ before: pendingTable.fields.length, field: { key: this.readRegister(insn.c, insn) }, child: nested });
          } else if (this.mutableFieldValue(insn.a, insn)) {
            if (this.hasFutureSetList(pendingTable, insn.pc, true)) {
              this.addSnapshottedField(pendingTable,
                {key: this.readRegister(insn.c, insn), value: this.readRegister(insn.a, insn)}, statements);
              return {statements};
            }
            // The value is a mutable local that gets reassigned later in the
            // block; capture the write as a statement so the table literal
            // does not read the final value.
            statements.push(...this.flushPending(pendingTable));
            statements.push({
              kind: "assign",
              targets: [{ kind: "index", table: this.readRegister(insn.b, insn), key: this.readRegister(insn.c, insn) }],
              values: [this.readRegister(insn.a, insn)],
            });
            return { statements };
          } else {
            this.addField(pendingTable, { key: this.readRegister(insn.c, insn), value: this.readRegister(insn.a, insn) });
          }
          return { statements };
        }
        statements.push({
          kind: "assign",
          targets: [{ kind: "index", table: this.readRegister(insn.b, insn), key: this.readRegister(insn.c, insn) }],
          values: [this.readRegister(insn.a, insn)],
        });
        break;
      case Opcode.SETTABLEKS:
      case Opcode.SETUDATAKS: {
        const name = this.stringConstant(insn.constantIndex ?? 0);
        const object = this.readRegister(insn.b, insn);
        const validFieldName = name !== undefined && isValidIdentifier(name);
        if (pendingTable && pendingTable.register === insn.b && name !== undefined) {
          // Bytecode keys are arbitrary strings. Only valid Luau identifiers
          // may be written as dotted properties or bare table fields.
          const fieldKey = validFieldName ? { name } : { key: lit(name) };
          const targetFor = (table: Expression): Expression =>
            validFieldName
              ? { kind: "property", object: table, name }
              : { kind: "index", table, key: lit(name) };
          const nested = this.nestedChildOf(insn.a, pendingTable);
          if (nested) {
            this.removePureField(pendingTable, { ...fieldKey, value: lit(null) });
            pendingTable.nested.push({ before: pendingTable.fields.length, field: fieldKey, child: nested });
          } else if (this.mutableFieldValue(insn.a, insn)) {
            if (this.hasFutureSetList(pendingTable, insn.pc, true)) {
              this.addSnapshottedField(pendingTable,
                {...fieldKey, value: this.readRegister(insn.a, insn)}, statements);
              return {statements};
            }
            // The value is a mutable local that gets reassigned later in the
            // block; capture the write as a statement so the table literal
            // does not read the final value.
            statements.push(...this.flushPending(pendingTable));
            statements.push({
              kind: "assign",
              targets: [targetFor(this.readRegister(insn.b, insn))],
              values: [this.readRegister(insn.a, insn)],
            });
            return { statements };
          } else {
            this.addField(pendingTable, { ...fieldKey, value: this.readRegister(insn.a, insn) });
          }
          return { statements };
        }
        const lifted = validFieldName ? this.tryLiftMethodAssignment(insn, name, object) : undefined;
        if (lifted) {
          statements.push(lifted);
        } else {
          const value = this.readRegister(insn.a, insn);
          // A plain assignment does not infer a closure debug name from
          // its dotted target. Only named function syntax and bare keys
          // inside table constructors do that in the pinned Luau parser.
          statements.push({
            kind: "assign",
            targets: [
              validFieldName
                ? { kind: "property", object, name: name! }
                : { kind: "index", table: object, key: this.constantExpr(insn.constantIndex ?? 0) },
            ],
            values: [value],
          });
        }
        break;
      }
      case Opcode.SETTABLEN:
        if (pendingTable && pendingTable.register === insn.b) {
          const nested = this.nestedChildOf(insn.a, pendingTable);
          if (nested) {
            this.removePureField(pendingTable, { key: lit(insn.c + 1), value: lit(null) });
            pendingTable.nested.push({ before: pendingTable.fields.length, field: { key: lit(insn.c + 1) }, child: nested });
          } else if (this.mutableFieldValue(insn.a, insn)) {
            // A numbered write captures the current register value just
            // like a named or computed key. Keep its slot and original
            // write position without forcing open list tails into scalars.
            this.addSnapshottedField(pendingTable,
              { key: lit(insn.c + 1), value: this.readRegister(insn.a, insn) }, statements);
          } else {
            this.addField(pendingTable, { key: lit(insn.c + 1), value: this.readRegister(insn.a, insn) });
          }
          return { statements };
        }
        statements.push({
          kind: "assign",
          targets: [{ kind: "index", table: this.readRegister(insn.b, insn), key: lit(insn.c + 1) }],
          values: [this.readRegister(insn.a, insn)],
        });
        break;
      case Opcode.NEWTABLE:
      case Opcode.DUPTABLE: {
        const fields = insn.opcode === Opcode.DUPTABLE ? this.dupTableFields(insn.d) : [];
        const template = insn.opcode === Opcode.DUPTABLE ? this.proto.constants[insn.d] : undefined;
        const templateKey = template?.kind === "table" && template.keys.length === 1
          ? this.stringConstant(template.keys[0]!) : undefined;
        if (this.env.get(insn.a)?.forwardRef) {
          // A constructor assigned directly to a live REF cell is observable
          // immediately by existing closures. Use the normal cell assignment
          // path, including aliases, instead of deferring it as a fresh local.
          const arrayReservation = fixedArrayReservation(insn, fields);
          const mixedReservation = fixedMixedReservation(insn, fields, fields);
          statements.push(...this.define(insn.a, {kind: "table", fields, ...(arrayReservation ? { arrayReservation } : {}),
            ...(mixedReservation ? { mixedReservation } : {})}, insn));
          return {statements};
        }
        return { statements, pendingTable: { register: insn.a, fields, nested: [], startPc: insn.pc,
          role: this.tableRole(insn), flushed: false, templateKey } };
      }
      case Opcode.SETLIST: {
        const startIndex = insn.aux ?? 1;
        const fields: TableField[] = [];
        if (insn.c !== 0) {
          const count = insn.c - 1;
          for (let i = 0; i < count; i++) {
            fields.push({ list: true, key: lit(startIndex + i), value: singleValue(this.readRegister(insn.b + i, insn)) });
          }
        } else {
          // MULTRET: fixed elements followed by one open pack register.
          const fixed = this.openPackFixed(insn.b);
          for (let i = 0; i < fixed; i++) {
            fields.push({ list: true, key: lit(startIndex + i), value: this.readRegister(insn.b + i, insn) });
          }
          fields.push({ list: true, key: lit(startIndex + fixed), value: this.readRegister(insn.b + fixed, insn) });
        }
        if (this.completePrivateOpenList(insn, fields, pendingTable, statements)) return {statements};
        if (pendingTable && pendingTable.register === insn.a) {
          const fixed = insn.c !== 0 ? fields.length : fields.length - 1;
          let snapshotThrough = -1;
          for (let index = 0; index < fixed; index++) {
            if (this.mutableFieldValue(insn.b + index, insn)) snapshotThrough = index;
          }
          for (const [index, field] of fields.entries()) {
            // A later captured-cell read must follow earlier deferred calls
            // in this list batch. Snapshot its entire scalar prefix in order;
            // the final open result pack retains its original list context.
            if (index <= snapshotThrough) {
              this.addSnapshottedField(pendingTable, field, statements);
            } else {
              this.addField(pendingTable, field);
            }
          }
          if(this.openVarargRecordSinks.has(insn.pc))statements.push(...this.flushPending(pendingTable));
          return { statements };
        }
        if (insn.c !== 0) {
          // SETLIST mutates the existing table; it never allocates a second
          // one. An earlier field/capture may already have forced the table
          // out of the constructor stack. Keep its identity and keyed fields.
          const target = this.readRegister(insn.a, insn);
          if (fields.length > 0) statements.push({
            kind: "assign",
            targets: fields.map(field => ({kind: "index", table: target, key: field.key!})),
            values: fields.map(field => field.value),
          });
          break;
        }
        const owner=this.privateOpenListOwner(insn);
        if(owner&&startIndex>1){
          const prefix=Array.from({length:startIndex-1},(_,i):TableField=>{
            const key=lit(i+1);
            return {list:true,key,value:{kind:"index",table:ident(owner),key}};
          });
          fields.unshift(...prefix);
        }
        const replacement: Expression={kind:"table",fields:normalizeArrayFields(fields)};
        if(owner) statements.push({kind:"assign",targets:[ident(owner)],values:[replacement]});
        else statements.push(...this.define(insn.a,replacement,insn,true));
        break;
      }
      case Opcode.AND:
      case Opcode.OR:
        // Both operands already hold VM values. Selecting a register against
        // itself is a scalar copy, even if its deferred producer is a call.
        // Normalization may decline a whole prototype; reconstruction must
        // still avoid evaluating that producer twice or reopening its pack.
        statements.push(...this.define(insn.a, insn.b === insn.c
          ? singleValue(this.readRegister(insn.b, insn))
          : {kind: "binary", op: binop(insn.opcode), left: this.readRegister(insn.b, insn), right: this.readRegister(insn.c, insn)}, insn));
        break;
      case Opcode.ADD:
      case Opcode.SUB:
      case Opcode.MUL:
      case Opcode.DIV:
      case Opcode.MOD:
      case Opcode.POW:
      case Opcode.IDIV:
        statements.push(
          ...this.define(
            insn.a,
            { kind: "binary", op: binop(insn.opcode), left: this.readRegister(insn.b, insn), right: this.readRegister(insn.c, insn) },
            insn,
          ),
        );
        break;
      case Opcode.ADDK:
      case Opcode.SUBK:
      case Opcode.MULK:
      case Opcode.DIVK:
      case Opcode.MODK:
      case Opcode.IDIVK:
      case Opcode.ANDK:
      case Opcode.ORK:
        statements.push(
          ...this.define(
            insn.a,
            { kind: "binary", op: binop(insn.opcode), left: this.readRegister(insn.b, insn), right: this.constantExpr(insn.c) },
            insn,
          ),
        );
        break;
      case Opcode.POWK: {
        const left = this.readRegister(insn.b, insn);
        const right = this.constantExpr(insn.c);
        let expression: Expression = {kind: "binary", op: "^", left, right};
        const value = this.closureEffects.valueAt(insn, insn.b);
        // The VM evaluates numeric POWK ^2/^3 with multiplication, whereas
        // compiler constant folding uses pow. Recovered immutable locals can
        // expose new folds and change the last bits. Preserve that VM order
        // only for proven numbers and operands that are safe to read again.
        if (right.kind === "literal" && right.value === 0.5 &&
            left.kind === "literal" && typeof left.value === "number" && left.value >= 0) {
          // POWK uses sqrt at runtime, unlike a newly exposed source
          // constant fold through pow. In particular sqrt(-0) is -0.
          expression = lit(Math.sqrt(left.value));
        } else if (right.kind === "literal" && right.value === 0.5 &&
            (left.kind === "literal" || left.kind === "identifier")) {
          const base = left.kind === "literal" && typeof left.value === "number"
            ? left.value : this.immediateNumericValue(value, insn.pc);
          if (base !== undefined && (base < 0 || Object.is(base, -0))) {
            // Keep the original runtime sqrt for negative constants; a
            // constant-folded pow turns sqrt(-inf) into +inf. Also avoid
            // serializing a host-generated NaN or changing its raw bits.
            const scratch = this.allocator.reserve("root");
            this.declareInScope(scratch);
            statements.push({kind: "local", names: [scratch], values: [left]},
              {kind: "assign", targets: [ident(scratch)], values: [
                {kind: "binary", op: "^", left: ident(scratch), right}]});
            expression = ident(scratch);
          }
        } else if (right.kind === "literal" && (right.value === 2 || right.value === 3) &&
            !this.env.get(insn.b)?.forwardRef && this.isKnownNumber(value, insn.pc)) {
          let operand = left;
          if (left.kind !== "literal" && left.kind !== "identifier") {
            // Materialize the reaching numeric expression only once. A
            // recompiled power with two constant operands can use pow and
            // round differently from this opcode's left-associated multiply.
            const name = this.allocator.reserve("base");
            this.declareInScope(name);
            statements.push({kind:"local",names:[name],values:[left]});
            operand = ident(name);
          }
          expression = {kind: "binary", op: "*", left: operand, right: cloneExpr(operand)};
          if (right.value === 3) expression = {kind: "binary", op: "*", left: expression, right: cloneExpr(operand)};
        } else if (this.module.version<=6 && insn.c===255 && right.kind==="literal" &&
            (right.value===2 || right.value===3 || right.value===0.5) &&
            this.proto.maxStackSize<=180 &&
            !this.module.strings.some(name=>name==="debug" || name==="getfenv" || name==="setfenv") &&
            this.proto.instructions.filter(site=>site.opcode===Opcode.POWK && site.c===255).length===1) {
          // A saturated legacy constant table can move the exponent beyond
          // the one-byte slot on recompilation, silently replacing POWK by
          // POW and losing the VM's specialized operation. A bounded local
          // helper has its own constant pool, evaluates the base once, and
          // leaves the VM's mixed-type/metamethod dispatch intact.
          const helper=this.allocator.reserve("power");
          const operand=this.allocator.reserve("operand");
          this.declareInScope(helper);
          statements.push({kind:"function-decl",local:true,name:helper,params:[operand],isVararg:false,
            body:block([{kind:"return",values:[{kind:"binary",op:"^",left:ident(operand),right}]}])});
          expression={kind:"call",callee:ident(helper),args:[left],open:false,preserveBoundary:true};
        }
        statements.push(...this.define(insn.a, expression, insn));
        break;
      }
      case Opcode.SUBRK:
      case Opcode.DIVRK:
        statements.push(
          ...this.define(
            insn.a,
            { kind: "binary", op: binop(insn.opcode), left: this.constantExpr(insn.b), right: this.readRegister(insn.c, insn) },
            insn,
          ),
        );
        break;
      case Opcode.NOT:
      case Opcode.MINUS:
      case Opcode.LENGTH:
        statements.push(
          ...this.define(insn.a, { kind: "unary", op: unop(insn.opcode), argument: this.readRegister(insn.b, insn) }, insn),
        );
        break;
      case Opcode.CONCAT: {
        let expr: Expression = this.readRegister(insn.c, insn);
        for (let register = insn.c - 1; register >= insn.b; register--) {
          expr = { kind: "binary", op: "..", left: this.readRegister(register, insn), right: expr };
        }
        statements.push(...this.define(insn.a, expr, insn));
        break;
      }
      case Opcode.NAMECALL:
      case Opcode.NAMECALLUDATA:
        this.env.set(insn.a, {
          name: undefined,
          expression: {
            kind: "method-call",
            object: this.readRegister(insn.b, insn),
            name: this.stringConstant(insn.constantIndex ?? 0) ?? "method",
            args: [],
            open: false,
          },
          pinned: false,
          methodSelf: insn.b,
        });
        // The self copy is a transient object reference; it must never be
        // pinned (the register is usually reused right after the call).
        this.env.set(insn.a + 1, { expression: this.readRegister(insn.b, insn), pinned: false });
        break;
      case Opcode.CALL:
      case Opcode.CALLFB: {
        const resultCount = insn.call?.resultCount ?? 0;
        const argCount = insn.call?.argumentCount ?? 0;
        const calleeBinding = this.env.get(insn.a);
        let expression: Expression;
        if (calleeBinding?.methodSelf !== undefined && calleeBinding.expression.kind === "method-call") {
          const args: Expression[] = [];
          if (argCount === "multret") {
            args.push(...this.openArgs(insn.a + 2, insn));
          } else {
            const n = Math.max(argCount - 1, 0);
            for (let i = 0; i < n; i++) {
              const arg = this.readRegister(insn.a + 2 + i, insn);
              args.push(i === n - 1 ? singleValue(arg) : arg);
            }
          }
          expression = { ...calleeBinding.expression, args, open: argCount === "multret",
            evaluation: this.callEvaluation(insn, args.length, true) };
        } else {
          const args: Expression[] = [];
          if (argCount === "multret") {
            args.push(...this.openArgs(insn.a + 1, insn));
          } else {
            for (let i = 0; i < argCount; i++) {
              const arg = this.readRegister(insn.a + 1 + i, insn);
              args.push(i === argCount - 1 ? singleValue(arg) : arg);
            }
          }
          const raw = normalizationSource(this.proto);
          const nativeSourceLine = lineAt(raw,insn.originalPc??insn.pc);
          expression = { kind: "call", callee: this.readRegister(insn.a, insn), args, open: argCount === "multret",
            nativeSourceLine, evaluation: this.callEvaluation(insn, args.length, false),
            ...(this.needsCallBoundary(insn) ? {preserveBoundary: true} : {}) };
        }
        // A call consumes the previous top and establishes its own results.
        this.openPacks.clear();
        // Merged results belong to the outer scope before a generic-for or
        // other consumer reads them. Keep the call and its arity in this arm.
        if (typeof resultCount === "number" && resultCount > 1 &&
            this.emitFixedResultPhis(insn, resultCount, expression, statements)) break;
        if (resultCount === 0) {
          // CALL consumes the callee slot. Keeping a NAMECALL placeholder
          // here lets a later phi initializer execute that method again.
          this.env.delete(insn.a);
          statements.push({ kind: "expression-stmt", expression });
        } else if (resultCount === "multret") {
          this.openPacks.add(insn.a);
          const forwarded = this.isTerminalPathPackProducer(insn.pc) || this.isPackForwarded(insn.a, insn.pc);
          statements.push(...this.define(insn.a, expression, insn, !forwarded));
        } else if (resultCount === 3 && this.isGenericPrepTarget(insn.a, insn.pc)) {
          // The generic loop consumes the whole iterator triple, including
          // implicit state/control slots. Keep its producer for the loop header.
          this.env.set(insn.a, { expression, pinned: false });
        } else if (resultCount === 1) {
          statements.push(...this.define(insn.a, expression, insn));
        } else {
          const names: string[] = [];
          for (let i = 0; i < resultCount; i++) {
            names.push(this.bindLocal(insn.a + i, insn.pc + insn.width, i === 0 ? "result" : "value"));
          }
          statements.push({ kind: "local", names, values: [expression] });
        }
        break;
      }
      case Opcode.RETURN: {
        if (this.terminalVarargReturns.has(insn.pc)) {
          statements.push({ kind: "return", values: [{ kind: "vararg" }] });
          break;
        }
        const count = insn.b === 0 ? -1 : insn.b - 1;
        const values: Expression[] = [];
        if (count < 0) {
          // RETURN B=0 forwards a variable-length final pack, but can also
          // contain fixed leading values: return count(...), ...
          // The prior implementation returned only R[A] and silently lost
          // trailing open packs from GETVARARGS or CALL.
          const hasOpenTail = [...this.openPacks].some((register) =>
            register >= insn.a && register < this.proto.maxStackSize);
          values.push(...(hasOpenTail
            ? this.openArgs(insn.a, insn)
            : [this.readRegister(insn.a, insn)]));
        } else {
          for (let i = 0; i < count; i++) {
            const value = this.readRegister(insn.a + i, insn);
            values.push(i === count - 1 ? singleValue(value) : value);
          }
        }
        const raw = insn.b === 2 ? normalizationSource(this.proto) : undefined;
        const pc = insn.originalPc ?? insn.pc;
        const origin = raw?.instructions[firstInstructionAtOrAfter(raw.instructions, pc)];
        const register = origin?.pc === pc && origin.opcode === Opcode.RETURN && origin.b === 2 ? origin.a : undefined;
        statements.push({ kind: "return", values, ...(insn.b === 2 ? { nativeReturn: { prototypeId: this.proto.id, pc: insn.pc, register } } : {}) });
        break;
      }
      case Opcode.GETVARARGS:
        if (this.terminalVarargProducers.has(insn.pc)) break;
        if (insn.b === 0) {
          this.openPacks.clear();
          this.openPacks.add(insn.a);
          statements.push(
            ...this.define(insn.a, { kind: "vararg" }, insn, !this.isTerminalPathPackProducer(insn.pc) && !this.isPackForwarded(insn.a, insn.pc)),
          );
        } else {
          const count = insn.b - 1;
          if (!this.emitFixedResultPhis(insn, count, { kind: "vararg" }, statements)) {
            const names: string[] = [];
            for (let i = 0; i < count; i++) {
              names.push(this.bindLocal(insn.a + i, insn.pc, i === 0 ? "first" : "value"));
            }
            if (names.length > 0) {
              statements.push({ kind: "local", names, values: [{ kind: "vararg" }] });
            }
          }
        }
        break;
      case Opcode.NEWCLOSURE:
      case Opcode.DUPCLOSURE:
        statements.push(...this.emitClosure(insn));
        break;
      case Opcode.CLOSEUPVALS:
        this.localFactories.clear();
        for (const [register, binding] of this.env) {
          if (register >= insn.a && binding.forwardRef) {
            // The register still holds a readable value, but its closed cell
            // belongs to existing closures. A later definition in this slot
            // must not adopt that cell as its phi assignment target.
            this.env.set(register, { ...binding, forwardRef: false, alias: true });
          }
        }
        break;
      case Opcode.PREPVARARGS:
      case Opcode.FASTCALL:
      case Opcode.FASTCALL1:
      case Opcode.FASTCALL2:
      case Opcode.FASTCALL2K:
      case Opcode.FASTCALL3:
      case Opcode.FASTPCALL:
      case Opcode.CAPTURE:
      case Opcode.NOP:
      case Opcode.COVERAGE:
      case Opcode.BREAK:
        break;
      default:
        break;
    }
    return { statements };
  }

  // -------------------------------------------------------- closures

  private emitClosure(insn: DecodedInstruction): Statement[] {
    let child: Prototype | undefined;
    if (insn.opcode === Opcode.NEWCLOSURE) {
      const childId = this.proto.childProtoIds[insn.d];
      child = childId !== undefined ? this.module.prototypes[childId] : undefined;
    } else {
      const constant = this.proto.constants[insn.d];
      if (constant?.kind === "closure") {
        child = this.module.prototypes[constant.protoId];
      }
    }
    if (!child) {
      return [];
    }
    // Within a proved private numeric family the child never escapes; the
    // body can be factored for either opcode. Do not use the ordinary
    // constant-sharing alias, which this factory path will not declare.
    const privateDup = insn.opcode === Opcode.DUPCLOSURE && this.family?.members.has(child.id) === true;
    const shared = insn.opcode === Opcode.DUPCLOSURE && !privateDup ? this.sharedClosureConstants.get(insn.d) : undefined;
    if (shared && shared.pc !== insn.pc) {
      if (!shared.factory) return this.define(insn.a, ident(shared.name), insn);
      const name=this.allocator.reserve("closureValue");
      this.declareInScope(name);
      // Materialize at the original load, before any subsequent environment
      // change or effect. Only the resulting value may be deferred.
      return [{kind:"local",names:[name],values:[{kind:"call",callee:ident(shared.factory),args:[],open:false}]},
        ...this.define(insn.a,ident(name),insn)];
    }
    const captures = this.capturesAfter(insn.pc);
    const cacheMiss = insn.opcode === Opcode.DUPCLOSURE && this.isGuaranteedCacheMiss(insn, captures);
    if (cacheMiss) this.reconstructionNames.identityDiagnostic("closure-identity-entry-assumption", this.proto.id, insn.pc,
      "This guaranteed cache miss uses a first-capture proof from main's initial loader environment. " +
      "An external environment change before main's first activation is outside that proof.");
    // Captured pending tables must be materialized before their names are read.
    const statements: Statement[] = [];
    const valueSnapshots = new Map<number, string>();
    let hasFreshSnapshot = false;
    const freshStatements: Statement[] = [];
    const mergedLocals = new Set(this.phiNames.values());
    const stableRootClosure = this.proto === this.mainProto && insn.opcode === Opcode.NEWCLOSURE;
    const scalarCaptureTypes = stableRootClosure
      ? nativeUpvalueTypes(normalizationSource(child), this.module.typesVersion) : undefined;
    const sharesReferenceCell = captures.some(item => item.capture?.type === CaptureType.REF && item.capture.source !== insn.a);
    for (const [captureIndex, cap] of captures.entries()) {
      const source = cap.capture?.source ?? -1;
      const pending = this.pendingOf(source);
      if (pending && !pending.flushed) {
        statements.push(...this.flushPending(pending));
      }
      // A REF capture is a real variable. Pin an unpinned temp so the child
      // mutates a named local, not a ghost `callback`.
      if (cap.capture?.type === CaptureType.REF && source !== insn.a) {
        statements.push(...this.pinRefCapture(source, insn.pc));
      }
      if (cap.capture?.type === CaptureType.VAL && source !== insn.a) {
        const binding = this.env.get(source);
        // Pinning only gives an expression a name. A phi's named cell can
        // still be assigned on the next loop iteration; VAL captures the
        // current value, not that cell. Keep the snapshot separate from the
        // register environment so REF captures retain their original owner.
        // NEWCLOSURE must remain fresh when a deferred capture would otherwise
        // disappear into a literal/global in the child. A private, separately
        // assigned snapshot is a written local to Luau's shouldShareClosure;
        // it prevents DUPCLOSURE without changing any other closure's captures.
        const chunkLoop = this.proto === this.mainProto &&
          (this.cyclicBlocks ??= findCyclicBlocks(this.ir.cfg)).has(this.ir.cfg.blockOfPc.get(insn.pc)!);
        const repeated = this.proto !== this.mainProto || chunkLoop;
        // Luau shares a closure only when its upvalues fold to constants or
        // are unwritten top-level locals. A snapshot of a value that cannot
        // be a compile-time constant is an ordinary local of this activation.
        const runtimeValue = binding !== undefined && !binding.pinned && this.isRuntimeValue(binding.expression);
        const freshSnapshot = !hasFreshSnapshot && binding && (cacheMiss ||
          (!runtimeValue && repeated && insn.opcode === Opcode.NEWCLOSURE &&
          (Boolean(chunkLoop && binding.name && this.scopeStack[0]?.has(binding.name) && !binding.forwardRef && !mergedLocals.has(binding.name)) || binding.expression.kind === "literal" || !binding.pinned || !binding.name || !this.isDeclaredInScope(binding.name))));
        // Preserve a proven scalar CAPTURE VAL as a lexical constant when
        // another original reference cell already prevents sharing. Unlike
        // the freshness snapshot this declaration must not turn into REF.
        const lexicalNumericCapture = binding?.expression.kind === "literal" &&
          typeof binding.expression.value === "number" && Number.isFinite(binding.expression.value) &&
          !chunkLoop && sharesReferenceCell && scalarCaptureTypes?.[captureIndex] === 2;
        // A stripped O0 LOADNIL can remain a genuine captured lexical
        // slot. Substituting a literal loses that slot even though runtime
        // equality is unchanged. Only preserve the native read case.
        const lexicalNilCapture = binding?.expression.kind === "literal" && binding.expression.value === null &&
          !chunkLoop && scalarCaptureTypes?.[captureIndex] === 15 &&
          child.instructions.some(op=>op.opcode===Opcode.GETUPVAL&&op.b===captureIndex);
        // In a one-shot root region an immutable captured snapshot is enough:
        // a later REF or scalar parent update must not turn the earlier
        // VAL closure into a reader of the rewritten lexical cell.
        const beforeCellMutation = !repeated && !shared && binding?.pinned && binding.name &&
          binding.expression.kind === "identifier" &&
          (this.valueGetsLaterRef(cap, source) || this.valueFeedsParentRewrite(cap, source));
        if (binding && !valueSnapshots.has(source) && (beforeCellMutation || freshSnapshot || lexicalNumericCapture || lexicalNilCapture ||
            (binding.expression.kind !== "literal" &&
            (!binding.pinned || binding.forwardRef || (binding.name && mergedLocals.has(binding.name)))))) {
          const name = this.allocator.reserve((runtimeValue ? nameHint(binding.expression) : undefined) ?? "captured");
          if (freshSnapshot) {
            freshStatements.push({kind: "local", names: [name], values: []},
              {kind: "assign", targets: [ident(name)], values: [binding.expression]});
            hasFreshSnapshot = true;
          } else {
            statements.push({kind: "local", names: [name], values: [binding.expression],
              ...(beforeCellMutation ? {syntheticValueSnapshot: true, preserveEvaluationOrder: true} : {})});
            this.declareInScope(name);
            if (!binding.pinned) this.env.set(source, { name, expression: ident(name), pinned: true });
          }
          valueSnapshots.set(source, name);
        }
      }
    }
    const debug = child.debugName ?? debugNameAt(this.proto, insn.a, insn.pc + insn.width);
    const fieldName = this.nextFieldName(insn);
    const mutable = captures.some((capture) => capture.capture?.type === CaptureType.REF);
    const selfCaptured = captures.some((capture) => capture.capture?.source === insn.a);
    // A different export key cannot carry the prototype's debug name. Keep
    // its named lexical binding at this creation site instead of making an
    // anonymous literal in an aliased record field.
    const onlyField = !hasFreshSnapshot && Boolean(fieldName) &&
      (child.debugName === undefined || child.debugName === fieldName) &&
      !selfCaptured && !mutable && this.onlyUsedAsFieldWrite(insn);
    const existing = this.env.get(insn.a);
    const join = shared || existing?.forwardRef ? undefined : this.phiBinding(insn.a, insn);
    // A VAL self capture must retain this particular function if a later
    // branch or loop iteration overwrites the join. A REF self capture must
    // observe writes to the destination cell instead.
    const capturesSelfValue = captures.some(cap => cap.capture?.type === CaptureType.VAL && cap.capture.source === insn.a);
    const capturesSelfRef = captures.some(cap => cap.capture?.type === CaptureType.REF && cap.capture.source === insn.a);
    const preferred =
      (existing?.forwardRef ? existing.name : undefined) ??
      debug ??
      fieldName ??
      this.pendingCallbackHint(insn.a) ??
      peekPredicateName(child) ??
      "function";
    const name = shared?.name ?? (capturesSelfValue ? undefined : join) ?? (
      existing?.forwardRef && existing.name
        ? existing.name
        : onlyField
          ? preferred
          : child.debugName === preferred ? this.allocator.claim(preferred)
          : debug === preferred ? this.allocator.take(preferred) : this.allocator.reserve(preferred));

    // Build the capture bindings for the child.
    const captureMap = new Map<number, CaptureBinding>();
    captures.forEach((cap, index) => {
      const source = cap.capture!.source;
      const snapshot = cap.capture!.type === CaptureType.VAL ? valueSnapshots.get(source) : undefined;
      if (snapshot) {
        captureMap.set(index, {name: snapshot, expression: ident(snapshot), mutable: false,
          prototypeId: this.closurePrototype(this.closureEffects.valueAt(cap, source))?.id});
        return;
      }
      if (source === insn.a && cap.capture!.type !== CaptureType.UPVAL) {
        captureMap.set(index, { name, expression: ident(name), mutable: cap.capture!.type === CaptureType.REF });
        return;
      }
      if (cap.capture!.type === CaptureType.UPVAL) {
        const parent = this.captures.get(source);
        if (parent) {
          captureMap.set(index, {
            name: parent.name,
            expression: parent.name ? ident(parent.name) : parent.expression,
            mutable: parent.mutable,
            prototypeId: parent.mutable ? undefined : parent.prototypeId,
          });
          return;
        }
        const fallback = this.upvalueName(source);
        captureMap.set(index, { name: fallback, expression: ident(fallback), mutable: false });
        return;
      }
      const binding = this.env.get(source);
      if (cap.capture!.type === CaptureType.REF) {
        let refName = binding?.name;
        if (refName && !this.isDeclaredInScope(refName)) {
          refName = undefined;
        }
        if (!refName) {
          const hint = this.futureClosureHint(source, insn.pc) ?? child.upvalueNames[index] ?? "callback";
          refName = this.futureClosureHint(source, insn.pc, true) === hint
            ? this.allocator.claim(hint) : this.allocator.reserve(hint);
          this.env.set(source, { name: refName, expression: ident(refName), pinned: true, forwardRef: true });
          this.declareInScope(refName);
        }
        this.refCells.add(refName);
        captureMap.set(index, { name: refName, expression: ident(refName), mutable: true });
      } else if (binding?.name && binding.pinned) {
        captureMap.set(index, { name: binding.name, expression: ident(binding.name), mutable: false,
          prototypeId: this.closurePrototype(this.closureEffects.valueAt(cap, source))?.id });
      } else if (binding) {
        captureMap.set(index, { name: undefined, expression: binding.expression, mutable: false,
          prototypeId: this.closurePrototype(this.closureEffects.valueAt(cap, source))?.id });
      } else {
        const fallback = child.upvalueNames[index] ?? `up${index}`;
        captureMap.set(index, { name: fallback, expression: ident(fallback), mutable: false });
      }
    });

    const capture = captureMap.get(0);
    if ((insn.opcode === Opcode.NEWCLOSURE || privateDup) && captures.length === 1 && capture?.mutable && capture.name &&
        !(captures[0]?.capture?.type === CaptureType.REF && captures[0].capture.source === insn.a)) {
      const mainCell = this.proto === this.mainProto && captures[0]?.capture?.type === CaptureType.REF ?
        captures[0].capture.source : undefined;
      const factories = this.factoriesFor(child, capture.name, captureMap, statements, mainCell);
      if (factories) {
        const factory: Expression = {kind: "property", object: ident(factories.table), name: "create" + child.id};
        return [...statements, ...this.define(insn.a, {kind: "call", callee: factory, args: [], open: false}, insn, true)];
      }
    }
    const reconstructed = buildFunction(this.module, child, new NameAllocator(this.allocator), captureMap, this.reconstructionNames);
    const rawChild=normalizationSource(child);
    let nativeLastBodyLine = rawChild.lineDefined;
    let linesProven = rawChild.lineDefined > 0 && rawChild.instructions.length > 0;
    for(const instruction of rawChild.instructions) {
      const line = lineAt(rawChild,instruction.pc);
      if (line===undefined || line<rawChild.lineDefined) { linesProven=false; break; }
      nativeLastBodyLine=Math.max(nativeLastBodyLine,line);
    }
    const singleLineBody=linesProven && nativeLastBodyLine===rawChild.lineDefined;
    const fn: Expression = {
      kind: "function-expr",
      ...(linesProven ? {nativeLastBodyLine}:{}),
      ...(singleLineBody ? {nativeSingleLineBody:true as const}:{}),
      debugName: child.debugName,
      firstParameterDebugName: child.numParams > 0 ? debugNameAt(child, 0, 0) ?? variadicEntryLabel(child, 0) : undefined,
      params: reconstructed.params,
      isVararg: child.isVararg,
      body: reconstructed.body,
      line: child.lineDefined || undefined,
      creationSite: {ownerProtoId: this.proto.id, pc: insn.pc},
      ...(insn.opcode === Opcode.DUPCLOSURE ? {closureIdentity: {
        ownerProtoId: this.proto.id, constantIndex: insn.d, childProtoId: child.id,
        pc: insn.pc, captureCount: captures.length,
        captureNames: [...captureMap.values()].every(capture => capture.name !== undefined)
          ? [...captureMap.values()].map(capture => capture.name!) : undefined,
      }} : {}),
    };

    if (shared) {
      if (shared.factory) {
        this.declareInScope(shared.factory);
        this.declareInScope(shared.name);
        const declaration = namedClosureDeclaration(fn);
        return [...statements,
          {kind:"function-decl",local:true,name:shared.factory,params:[],isVararg:true,
            body:block(declaration ? [declaration, {kind:"return",values:[ident(declaration.name)]}]
              : [{kind:"return",values:[fn]}])},
          {kind:"local",names:[shared.name],values:[{kind:"call",callee:ident(shared.factory),args:[],open:false}]},
          ...this.define(insn.a,ident(shared.name),insn)];
      }
      const declaration: Statement = shared.hoisted
        ? {kind: "assign", targets: [ident(shared.name)], values: [fn]}
        : {kind: "local", names: [shared.name], values: [fn]};
      this.declareInScope(shared.name);
      return [...statements, declaration, ...this.define(insn.a, ident(shared.name), insn)];
    }

    // A private capture lives only until creation; its closed upvalue survives.
    // Keeping hundreds of these cells in the factory scope exhausts registers
    // even though no later instruction can name them. The destination remains
    // in its original scope, and other REF capture declarations stay outside.
    const creation: Statement = {kind: "assign", targets: [ident(name)], values: [fn]};
    const scopedCreation: Statement = hasFreshSnapshot
      ? {kind: "do", body: block([...freshStatements, creation])} : creation;
    if (join) {
      if (!this.isDeclaredInScope(name)) {
        this.declareInScope(name);
        statements.push({kind: "local", names: [name], values: []});
      }
      if (name !== join) {
        return [...statements, scopedCreation, ...this.define(insn.a, ident(name), insn, false, join)];
      }
      const aliases = this.snapshotRegisterAliases(insn.a, name);
      this.env.set(insn.a, {name, expression: ident(name), pinned: true, forwardRef: capturesSelfRef});
      return [...statements, ...aliases, scopedCreation];
    }
    if (existing?.forwardRef && existing.name) {
      // MOVE keeps the old function value, while REF captures keep this cell.
      // Closure creation bypasses define(), so preserve deferred register
      // aliases here before overwriting the forward binding as well.
      statements.push(...this.snapshotRegisterAliases(insn.a, existing.name));
      this.env.set(insn.a, { name, expression: ident(name), pinned: true, forwardRef: true });
      return [...statements, scopedCreation];
    }
    if (selfCaptured || mutable) {
      this.env.set(insn.a, { name, expression: ident(name), pinned: true, forwardRef: capturesSelfRef });
      this.declareInScope(name);
      return [
        ...statements,
        { kind: "local", names: [name], values: [] },
        scopedCreation,
      ];
    }
    if (fieldName) {
      this.closureFields.set(name, { fieldName, tableRegister: this.nextFieldTable(insn), fn, params: reconstructed.params, isVararg: child.isVararg });
    }
    if (onlyField) {
      // The only use is `table.field = <closure>`; leave the function-expr
      // unpinned so SETTABLEKS can lift it without a dead local.
      this.env.set(insn.a, { name, expression: fn, pinned: false });
      return statements;
    }
    this.env.set(insn.a, { name, expression: ident(name), pinned: true });
    this.declareInScope(name);
    return hasFreshSnapshot
      ? [...statements, {kind: "local", names: [name], values: []}, scopedCreation]
      : [...statements, { kind: "local", names: [name], values: [fn] }];
  }

  /** Share code for repeated prototypes, but instantiate each closure at its
   * original site. A factory table belongs to exactly one lexical cell. */
  private factoriesFor(child: Prototype, cell: string, captures: Map<number, CaptureBinding>,
    statements: Statement[], mainCell?: number): PrototypeFactories | undefined {
    if (this.family?.members.has(child.id)) return this.family;
    const cached = this.localFactories.get(cell);
    if (!this.inDryRun && cached?.members.has(child.id) && this.isDeclaredInScope(cached.table)) return cached;
    const members = sharedPrototypeFamily(this.module, child, mainCell);
    if (!members) return;

    const table = this.allocator.reserve("closureFactories");
    const factories = {table, members: new Set(members.map(member => member.id))};
    statements.push({kind: "local", names: [table], values: [{kind: "table", fields: []}]});
    this.declareInScope(table);
    for (const member of members) {
      const impl = buildFunction(this.module, member, new NameAllocator(this.allocator), captures,
        this.reconstructionNames, factories);
      const literal: Extract<Expression, {kind: "function-expr"}> = {kind: "function-expr", params: impl.params,
        body: impl.body, isVararg: impl.isVararg, debugName: member.debugName, line: member.lineDefined || undefined};
      const named = namedClosureDeclaration(literal);
      const result: Statement = {kind: "return", values: [named ? ident(named.name) : literal]};
      statements.push({kind: "function-decl", name: table + ".create" + member.id, local: false,
        params: [], isVararg: true, body: block(named ? [named, result] : [result])});
    }
    if (!this.inDryRun) this.localFactories.set(cell, factories);
    return factories;
  }

  private closurePrototype(value: number | undefined): Prototype | undefined {
    value = this.closureEffects.root(value);
    const op = value === undefined ? undefined : this.ir.ssa.values[value]?.op;
    if (op?.kind === "constant") {
      const constant = this.proto.constants[op.constantIndex];
      return constant?.kind === "closure" ? this.module.prototypes[constant.protoId] : undefined;
    }
    if (op?.kind === "closure") return this.module.prototypes[this.proto.childProtoIds[op.protoIndex] ?? -1];
    if (op?.kind === "upvalue" && !op.write) {
      const capture = this.captures.get(op.index);
      return capture && !capture.mutable && capture.prototypeId !== undefined
        ? this.module.prototypes[capture.prototypeId] : undefined;
    }
    return undefined;
  }

  private callEvaluation(insn: DecodedInstruction, argumentCount: number, method: boolean): {
    ownerProtoId: number; pc: number; operandPcs: (number | undefined)[];
  } {
    const registers = [insn.a, ...Array.from({length: argumentCount}, (_, index) => insn.a + (method ? 2 : 1) + index)];
    const operandPcs = registers.map((register, index) => {
      let value = this.closureEffects.root(this.closureEffects.valueAt(insn, register));
      let definition = value === undefined ? undefined : this.ir.ssa.values[value];
      // Luau evaluates a colon call's receiver, then arguments, then NAMECALL
      // does the method lookup (Compiler.cpp:1524-1589 at 9d7748a4).
      if (method && index === 0 && definition?.op.kind === "namecall") {
        value = this.closureEffects.root(definition.op.object);
        definition = value === undefined ? undefined : this.ir.ssa.values[value];
      }
      // A definition in this block (or a parameter) has an unambiguous order.
      // Cross-block expressions require a separate dominance/lifetime proof.
      return definition && (definition.op.kind === "parameter" || definition.block === this.ir.cfg.blockOfPc.get(insn.pc))
        ? definition.pc : undefined;
    });
    return {ownerProtoId: this.proto.id, pc: insn.pc, operandPcs};
  }

  /** Reconstructing an indirect bytecode closure as a named literal can make
   * O2 inline it for the first time. Preserve the original call boundary when
   * that would move environment reads, effects, or closure-cache ownership. */
  private needsCallBoundary(insn: DecodedInstruction): boolean {
    const value = this.closureEffects.root(this.closureEffects.valueAt(insn, insn.a));
    // Cleanup can absorb a field store into a table constructor. Luau then
    // follows that constructor through getFunctionExpr and inlines a function
    // whose original indirect CALL retained its own environment. Keep every
    // ordinary table-derived call boundary, without claiming the field holds
    // one particular prototype. GETIMPORT/FASTCALL evaluation stays separate.
    if (value !== undefined && this.ir.ssa.values[value]?.op.kind === "table-get") return true;
    const child = this.closurePrototype(value);
    if (!child) return false;
    return child.instructions.some(instruction =>
      instruction.opcode === Opcode.NEWCLOSURE || instruction.opcode === Opcode.DUPCLOSURE) ||
      !this.closureEffects.neutral(insn, false);
  }

  /** A mismatching clone never replaces K. Once a closed, bounded entry prefix
   * proves its first captures, a value from a different closure constant cannot
   * match that slot later, even if both constants reference the same child.
   * This is a sufficient proof only; unknown entry paths/captures stay unknown. */
  private isGuaranteedCacheMiss(insn: DecodedInstruction, captures: DecodedInstruction[]): boolean {
    const prime = this.reconstructionNames.closureCachePrimes.get(closureCacheKey(this.proto.id, insn.d));
    if (!prime || prime.length !== captures.length) return false;
    return captures.some((capture, index) => {
      if (capture.capture?.type !== CaptureType.VAL || capture.capture.source === insn.a) return false;
      const first = prime[index];
      if (first?.kind !== "closureConstant") return false;
      const value = this.closureEffects.root(this.closureEffects.valueAt(capture, capture.capture.source));
      const load = value === undefined ? undefined : this.ir.ssa.values[value]?.instruction;
      return load?.opcode === Opcode.DUPCLOSURE &&
        (first.ownerProtoId !== this.proto.id || first.constantIndex !== load.d);
    });
  }

  /** A method call, or a field read rooted in a lexical binding, is evaluated
   * when it runs. Literals, globals and library members may fold. */
  private isRuntimeValue(expression: Expression): boolean {
    if (expression.kind === "method-call") return true;
    let root: Expression = expression;
    let depth = 0;
    while (root.kind === "property" || root.kind === "index") {
      if (root.kind === "index" && root.key.kind !== "literal" && root.key.kind !== "identifier") return false;
      root = root.kind === "property" ? root.object : root.table;
      depth += 1;
    }
    return depth > 0 && root.kind === "identifier" && this.isDeclaredInScope(root.name);
  }

  private upvalueUse(e: Expression, slot: number): Expression {
    return e.kind==="identifier"&&this.reconstructionNames.reusableCaptureProtos.has(this.proto.id)
      ? {...e,nativeUpvalueSlot:{prototypeId:this.proto.id,slot}} : e;
  }

  private upvalueExpr(index: number): Expression {
    const binding = this.captures.get(index);
    const e = binding?.mutable && binding.name ? ident(binding.name) :
      binding?.expression ?? ident(this.upvalueName(index));
    return this.upvalueUse(e, index);
  }

  private upvalueName(index: number): string {
    const binding = this.captures.get(index);
    if (binding?.name) {
      return binding.name;
    }
    return this.proto.upvalueNames[index] ?? `up${index}`;
  }

  /** Turn a REF-captured register into a real named local before the child is built. */
  private pinRefCapture(register: number, fromPc: number): Statement[] {
    const existing = this.env.get(register);
    if (existing?.name && existing.pinned && this.isDeclaredInScope(existing.name)) {
      // Copies made before the first REF capture still own their old values.
      // Once the cell is open, child calls can mutate it without a local write.
      const aliases = existing.forwardRef ? [] : this.snapshotRegisterAliases(register, existing.name);
      this.env.set(register, { ...existing, forwardRef: true });
      return aliases;
    }
    if (existing && !existing.name) {
      const name = this.allocator.reserve(nameHint(existing.expression) ?? "value");
      this.declareInScope(name);
      this.env.set(register, { name, expression: ident(name), pinned: true, forwardRef: true });
      return [{ kind: "local", names: [name], values: [existing.expression] }];
    }
    const hint = this.futureDefineHint(register, fromPc) ?? "value";
    const name = this.futureClosureHint(register, fromPc, true) === hint
      ? this.allocator.claim(hint) : this.allocator.reserve(hint);
    this.declareInScope(name);
    this.env.set(register, { name, expression: ident(name), pinned: true, forwardRef: true });
    return [{ kind: "local", names: [name], values: [] }];
  }

  /** Hint a not-yet-defined register from how it is first written after `fromPc`. */
  private futureDefineHint(register: number, fromPc: number): string | undefined {
    const closure = this.futureClosureHint(register, fromPc);
    if (closure) {
      return closure;
    }
    for (const other of this.proto.instructions) {
      if (other.pc <= fromPc) {
        continue;
      }
      if (other.opcode === Opcode.CAPTURE || other.opcode === Opcode.NOP) {
        continue;
      }
      if (!other.defs.includes(register)) {
        continue;
      }
      if (other.opcode === Opcode.CALL || other.opcode === Opcode.CALLFB) {
        const callee = this.env.get(other.a)?.expression;
        if (callee?.kind === "method-call" && (callee.name === "Connect" || callee.name === "Once")) {
          return "connection";
        }
        if (callee?.kind === "method-call" && callee.name === "Create") {
          return "tween";
        }
      }
      if (other.opcode === Opcode.LOADN && other.d === 0) {
        return "count";
      }
      if (other.opcode === Opcode.LOADNIL) {
        return "value";
      }
      return undefined;
    }
    return undefined;
  }

  private willBeRefCaptured(register: number, fromPc: number): boolean {
    const instructions = this.proto.instructions;
    for (let i = this.firstInstructionAfter(fromPc); i < instructions.length; i++) {
      const insn = instructions[i]!;
      if (insn.opcode === Opcode.CAPTURE && insn.capture?.type === CaptureType.REF && insn.capture.source === register) {
        return true;
      }
      if (insn.defs.includes(register)) {
        return false;
      }
    }
    return false;
  }

  private capturesAfter(pc: number): DecodedInstruction[] {
    const captures: DecodedInstruction[] = [];
    const instructions = this.proto.instructions;
    for (let i = this.firstInstructionAfter(pc); i < instructions.length; i++) {
      const insn = instructions[i]!;
      if (insn.opcode !== Opcode.CAPTURE) {
        break;
      }
      captures.push(insn);
    }
    return captures;
  }

  /** The name of the table field this closure is immediately assigned to. */
  private nextFieldName(insn: DecodedInstruction): string | undefined {
    const next = this.nextFieldWrite(insn);
    if (!next) {
      return undefined;
    }
    const name = this.stringConstant(next.constantIndex ?? 0);
    return name && isValidIdentifier(name) ? name : undefined;
  }

  private nextFieldTable(insn: DecodedInstruction): number {
    return this.nextFieldWrite(insn)?.b ?? -1;
  }

  /** True when the closure register is written to exactly one table field and
   * never read afterwards (so a local binding would be dead). */
  private onlyUsedAsFieldWrite(insn: DecodedInstruction): boolean {
    const register = insn.a;
    let writes = 0;
    for (const other of this.proto.instructions) {
      if (other.pc <= insn.pc) {
        continue;
      }
      if (writes === 0 && (this.ir.cfg.blockOfPc.get(other.pc) !== this.ir.cfg.blockOfPc.get(insn.pc) ||
          other.opcode === Opcode.NEWCLOSURE || other.opcode === Opcode.DUPCLOSURE)) return false;
    if (other.opcode === Opcode.NOP) {
      continue;
    }
    if (other.opcode === Opcode.CAPTURE) {
      // A child that captures this register needs the local to stay.
      if (other.capture?.source === register || other.uses.includes(register)) {
        return false;
      }
      continue;
    }
    if (
      (other.opcode === Opcode.SETTABLEKS || other.opcode === Opcode.SETUDATAKS) &&
      other.a === register &&
      other.b !== register
    ) {
      writes += 1;
      continue;
    }
      // Deferring the literal to its field assignment must not change the
      // environment observed at creation or reorder another closure load.
      if (writes === 0 && !this.closureEffects.neutral(other, false)) return false;
      if (other.defs.includes(register)) {
        break;
      }
      if (other.uses.includes(register)) {
        return false;
      }
    }
    return writes === 1;
  }

  /** Look ahead for the NEWCLOSURE that will define `register` and steal its name. */
  private futureClosureHint(register: number, fromPc: number, debugOnly = false): string | undefined {
    for (const other of this.proto.instructions) {
      if (other.pc <= fromPc) {
        continue;
      }
      if (other.opcode === Opcode.CAPTURE || other.opcode === Opcode.NOP) {
        continue;
      }
      if ((other.opcode === Opcode.NEWCLOSURE || other.opcode === Opcode.DUPCLOSURE) && other.a === register) {
        const future = this.childOf(other);
        if (debugOnly) return future?.debugName;
        return (
          future?.debugName ??
          this.nextFieldName(other) ??
          (future ? peekPredicateName(future) : undefined) ??
          "callback"
        );
      }
      if (other.defs.includes(register)) {
        return undefined;
      }
    }
    return undefined;
  }

  private childOf(insn: DecodedInstruction): Prototype | undefined {
    if (insn.opcode === Opcode.NEWCLOSURE) {
      const childId = this.proto.childProtoIds[insn.d];
      return childId !== undefined ? this.module.prototypes[childId] : undefined;
    }
    const constant = this.proto.constants[insn.d];
    if (constant?.kind === "closure") {
      return this.module.prototypes[constant.protoId];
    }
    return undefined;
  }

  /** Name a closure from a pending NAMECALL / known callee sitting in a nearby register. */
  private pendingCallbackHint(register: number): string | undefined {
    for (let base = register - 1; base >= Math.max(0, register - 4); base--) {
      const expr = this.env.get(base)?.expression;
      if (!expr) {
        continue;
      }
      if (expr.kind === "method-call" && (expr.name === "Connect" || expr.name === "Once")) {
        return expr.object.kind === "property" ? eventCallbackName(expr.object.name) : "callback";
      }
      if (expr.kind === "property") {
        if (expr.object.kind === "identifier" && expr.object.name === "table" && expr.name === "sort") {
          return "compare";
        }
        if (expr.object.kind === "identifier" && expr.object.name === "coroutine" && expr.name === "create") {
          return "routine";
        }
        if (expr.object.kind === "identifier" && expr.object.name === "task") {
          if (expr.name === "delay") {
            return "delayed";
          }
          if (expr.name === "spawn") {
            return "spawned";
          }
        }
      }
      if (expr.kind === "identifier") {
        if (expr.name === "xpcall") {
          return "onError";
        }
        if (expr.name === "pcall") {
          return "protected";
        }
      }
    }
    return undefined;
  }

  private nextFieldWrite(insn: DecodedInstruction): DecodedInstruction | undefined {
    const register = insn.a;
    for (const other of this.proto.instructions) {
      if (other.pc <= insn.pc) {
        continue;
      }
      if (other.opcode === Opcode.CAPTURE || other.opcode === Opcode.NOP) {
        continue;
      }
      if (
        (other.opcode === Opcode.SETTABLEKS || other.opcode === Opcode.SETUDATAKS) &&
        other.a === register &&
        other.b !== register
      ) {
        return other;
      }
      if (other.defs.includes(register)) {
        return undefined;
      }
      if (other.uses.includes(register)) {
        return undefined;
      }
    }
    return undefined;
  }

  private isGenericPrepTarget(register: number, fromPc: number): boolean {
    for (const insn of this.proto.instructions) {
      if (insn.pc <= fromPc) {
        continue;
      }
      if (insn.opcode === Opcode.FORGPREP || insn.opcode === Opcode.FORGPREP_INEXT || insn.opcode === Opcode.FORGPREP_NEXT) {
        if (insn.a === register) {
          return this.callDefinedSlot(register, register + 1, insn) &&
            this.callDefinedSlot(register, register + 2, insn);
        }
        return false;
      }
      if (insn.defs.includes(register)) {
        return false;
      }
    }
    return false;
  }

  // -------------------------------------------------------- open packs

  /** Number of fixed elements before the open pack of a SETLIST MULTRET. */
  private openPackFixed(register: number): number {
    let fixed = 0;
    while (register + fixed < this.proto.maxStackSize) {
      if (this.openPacks.has(register + fixed)) {
        break;
      }
      const binding = this.env.get(register + fixed);
      if (!binding) {
        break;
      }
      if (binding.expression.kind === "vararg") {
        break;
      }
      fixed += 1;
    }
    return fixed;
  }

  private openArgs(first: number, insn: DecodedInstruction): Expression[] {
    const args: Expression[] = [];
    let register = first;
    // Static leading registers are bounded by the prototype, not an arbitrary
    // argument limit. The final open pack itself may hold any number of values.
    while (register < this.proto.maxStackSize) {
      const binding = this.env.get(register);
      args.push(this.readRegister(register, insn));
      // A fixed one-result CALL also has a call expression in its binding.
      // Only a real open result pack (or an open vararg) terminates a B=0
      // argument list. Stopping at an arbitrary nested call silently drops
      // following arguments to print(f(), g(), h()).
      if (this.openPacks.has(register) || binding?.expression.kind === "vararg") {
        break;
      }
      register += 1;
    }
    return args;
  }

  private isPackForwarded(register: number, fromPc: number): boolean {
    let blockId = this.ir.cfg.blockOfPc.get(fromPc);
    const seen = new Set<number>();
    let first = true;
    while (blockId !== undefined && !seen.has(blockId)) {
      seen.add(blockId);
      const block = this.ir.cfg.blocks[blockId]!;
      for (const insn of block.instructions) {
        if (first && insn.pc <= fromPc) continue;
        if (
          // Open consumers read the dynamic top, even when a split control
          // chain separates their instruction words from the producer.
          (insn.opcode === Opcode.RETURN && insn.b === 0 && register >= insn.a) ||
          ((insn.opcode === Opcode.CALL || insn.opcode === Opcode.CALLFB) && insn.b === 0 && register >= insn.a + 1) ||
          (insn.opcode === Opcode.SETLIST && insn.c === 0 && register >= insn.b) ||
          (insn.opcode === Opcode.MOVE && insn.b === register)
        ) return true;
        if (insn.uses.includes(register) || insn.defs.includes(register) || insn.call ||
            (insn.opcode === Opcode.GETVARARGS && insn.b === 0)) return false;
      }
      first = false;
      const next: number | undefined = block.successors.length === 1 ? block.successors[0] : undefined;
      // A live branch, join or cycle requires a pack merge representation.
      // Unreachable predecessors cannot replace the dynamic top established
      // by this producer, and must not force its truncation to one scalar.
      const predecessors = next === undefined ? [] : this.ir.cfg.blocks[next]?.predecessors
        .filter(id => !this.ir.cfg.blocks[id]?.unreachable) ?? [];
      blockId = predecessors.length === 1 ? next : undefined;
    }
    return false;
  }

  private handleMove(insn: DecodedInstruction): Statement[] {
    const source = this.env.get(insn.b);
    if (source && !source.pinned && isPackish(source.expression) && this.openPacks.has(insn.b)) {
      // Unpacking a multret pack through consecutive MOVE instructions.
      // A deferred scalar CALL can also precede adjacent MOVEs (e.g. a swap).
      // Its neighboring register is an independent value, not another result.
      const moves: Array<{ dst: number; src: number }> = [{ dst: insn.a, src: insn.b }];
      for (const other of this.proto.instructions) {
        if (other.pc <= insn.pc) {
          continue;
        }
        const next = moves.length;
        if (other.opcode === Opcode.MOVE && other.a === insn.a + next && other.b === insn.b + next) {
          moves.push({ dst: other.a, src: other.b });
          continue;
        }
        break;
      }
      if (moves.length > 1) {
        const names: string[] = [];
        for (let i = 0; i < moves.length; i++) {
          names.push(this.bindLocal(moves[i]!.dst, insn.pc, i === 0 ? "result" : "value"));
        }
        for (let i = 0; i < moves.length; i++) {
          this.env.set(moves[i]!.src, { name: names[i], expression: ident(names[i]!), pinned: true, alias: true });
        }
        return [{ kind: "local", names, values: [source.expression] }];
      }
    }
    // A pin borrowed by a parameter can outlive a later branch-local reuse
    // of the scratch register. Save the copied value before the split, not
    // under one alternative's scope (whose env is rolled back at its join).
    const freezeCopy = Boolean(source?.pinned && source.name && !source.forwardRef && !source.alias &&
      insn.a < this.proto.numParams && insn.b >= this.proto.numParams && this.aliasedParameterOutlivesScratch(insn));
    return this.define(insn.a, this.readRegister(insn.b, insn), insn, freezeCopy);
  }

  private aliasedParameterOutlivesScratch(move: DecodedInstruction): boolean {
    const start = this.ir.cfg.blockOfPc.get(move.pc);
    if (start === undefined) return false;
    const visited = new Set<string>();
    const work = [{id:start, after:move.pc, overwritten:false}];
    while (work.length && visited.size < 40) {
      const {id,after,overwritten} = work.pop()!;
      const key = `${id}:${after}:${overwritten}`;
      if (visited.has(key)) continue;
      visited.add(key);
      const block = this.ir.cfg.blocks[id]!;
      let dirty = overwritten, killed = false;
      for (let i = firstInstructionAtOrAfter(block.instructions, after + 1); i < block.instructions.length; i++) {
        const insn = block.instructions[i]!;
        if (dirty && insn.uses.includes(move.a) && !isFakeUse(insn.opcode)) return true;
        if (insn.defs.includes(move.a) || (insn.call && insn.a <= move.a) ||
            (insn.opcode === Opcode.GETVARARGS && insn.b === 0 && insn.a <= move.a)) { killed = true; break; }
        if (insn.defs.includes(move.b) ||
            (insn.call?.resultCount === "multret" && insn.a <= move.b) ||
            (insn.opcode === Opcode.GETVARARGS && insn.b === 0 && insn.a <= move.b)) dirty = true;
      }
      if (!killed) for (const next of block.successors) work.push({id:next,after:-1,overwritten:dirty});
    }
    return false;
  }

  // -------------------------------------------------------- tables details

  private snapshotBranchOwnerAliases(split:number, first:number, second:number, join:number): Statement[] {
    const owners=new Map<string,number>(), aliases=new Map<string,Set<number>>();
    for(const [r,b] of this.env){
      if(!b.name||b.forwardRef||b.expression.kind!=="identifier"||b.expression.name!==b.name)continue;
      if(!b.alias){
        if(!owners.has(b.name))owners.set(b.name,r);
        else owners.set(b.name,-1); // ambiguous owner; let normal emits handle it
      } else {
        const set=aliases.get(b.name)??new Set<number>();
        set.add(r);aliases.set(b.name,set);
      }
    }
    if(!aliases.size)return [];
    this.liveness??=computeLiveness(this.ir.cfg);
    const live=this.liveness.liveIn[join];
    if(!live)return [];
    const needs=new Map<number,{name:string;slots:Set<number>}>();
    for(const [name,slots] of aliases){
      const register=owners.get(name);
      if(register===undefined||register<0||live.has(register)||!this.isDeclaredInScope(name))continue;
      const kept=new Set([...slots].filter(r=>live.has(r)));
      if(kept.size)needs.set(register,{name,slots:kept});
    }
    if(!needs.size)return [];
    const seen=new Set<number>(), work=[first,second], writes=new Set<number>();
    for(let n=0;n<work.length;n++){
      const id=work[n]!;
      if(id===join||id===split||seen.has(id))continue;
      if(seen.size>=64)return [];
      seen.add(id);
      const arm=this.ir.cfg.blocks[id];
      if(!arm||arm.unreachable)continue;
      for(const op of arm.instructions)for(const dest of op.defs){
        if(!needs.has(dest))continue;
        // An ordinary scratch definition gets a new local. The hazard is
        // an inner phi reusing the old owner on just one outer arm.
        const value=ssaDefAt(this.ir.ssa, id, op.pc, dest);
        if(value!==undefined&&this.phiInputs.get(value)?.length)writes.add(dest);
      }
      work.push(...arm.successors);
    }
    const out:Statement[]=[];
    for(const r of writes){
      const {name,slots}=needs.get(r)!;
      out.push(...this.snapshotRegisterAliases(r,name,slots));
    }
    return out;
  }

  /** Register copies retain the old value when an SSA binding is assigned. */
  private snapshotRegisterAliases(register: number, name: string, selected?: ReadonlySet<number>): Statement[] {
    const reads = (value: unknown): boolean => {
      if (!value || typeof value !== "object") return false;
      const node = value as {kind?: string; name?: string};
      if (node.kind === "function-expr") return false;
      if (node.kind === "identifier") return node.name === name;
      return Object.values(value).some(reads);
    };
    const aliases = [...this.env].filter(([slot, binding]) => slot !== register &&
      (!selected||selected.has(slot)) && !binding.forwardRef && reads(binding.expression));
    if (!aliases.length) return [];
    const snapshot = this.allocator.reserve("snapshot");
    this.declareInScope(snapshot);
    const replace = (value: any): any => {
      if (!value || typeof value !== "object" || value.kind === "function-expr") return value;
      if (value.kind === "identifier" && value.name === name) return ident(snapshot);
      if (Array.isArray(value)) return value.map(replace);
      return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, replace(child)]));
    };
    for (const [slot, binding] of aliases) {
      const expression = replace(binding.expression) as Expression;
      this.env.set(slot, {...binding, expression,
        ...(expression.kind === "identifier" ? {name: snapshot, pinned: true, alias: true} : {})});
    }
    return [{kind: "local", names: [snapshot], values: [ident(name)], syntheticValueSnapshot: true}];
  }

  private tableRole(insn: DecodedInstruction): string {
    if (this.proto === this.mainProto) {
      const ret = this.proto.instructions.find((i) => i.opcode === Opcode.RETURN);
      if (ret && ret.b === 2 && ret.a === insn.a) {
        return "module";
      }
    }
    return "config";
  }

  private isEscaping(expression: Expression): boolean {
    if (expression.kind === "function-expr" || expression.kind === "table") {
      return true;
    }
    if (expression.kind === "method-call") {
      return expression.name === "GetService" || expression.name === "WaitForChild";
    }
    return expression.kind === "call" && expression.callee.kind === "identifier" && expression.callee.name === "require";
  }

  private nestedChildOf(register: number, parent: PendingTable): PendingTable | undefined {
    const child = this.pendingOf(register);
    return child && child !== parent ? child : undefined;
  }

  private addField(pending: PendingTable, field: TableField): void {
    this.removePureField(pending, field);
    pending.fields.push(field);
  }

  /** Snapshot a field's current operands without closing a constructor that
   * still receives SETLIST batches. In particular, an open tail must remain
   * in its list context so all results, including nil holes, are preserved. */
  private addSnapshottedField(pending: PendingTable, field: TableField, statements: Statement[]): void {
    const snapshot = (value: Expression): Expression => {
      if (value.kind === "literal") return value;
      const name = this.allocator.reserve("field");
      this.declareInScope(name);
      statements.push({kind: "local", names: [name], values: [singleValue(value)]});
      const read = ident(name);
      this.fieldSnapshots.add(read);
      return read;
    };
    this.addField(pending, {...field, ...(field.key ? {key: snapshot(field.key)} : {}), value: snapshot(field.value)});
  }

  private isLiteralList(fields: TableField[]): boolean {
    let index = this.literalListPrefixes.get(fields) ?? 0;
    for (; index < fields.length; index++) {
      const field = fields[index]!;
      if (!field.list || field.key?.kind !== "literal" || field.value.kind !== "literal") break;
    }
    if (index > 0) this.literalListPrefixes.set(fields, index);
    return index === fields.length;
  }

  private removePureField(pending: PendingTable, field: TableField): void {
    const fields = pending.fields;
    // No list entry is removable, regardless of whether its ordered value
    // was snapshotted into a local or its last value is an open pack. The
    // checked prefix remains valid: rewrites keep each list flag and this
    // method only splices non-list entries outside that prefix.
    let prefix = this.listFieldPrefixes.get(fields) ?? 0;
    while (prefix < fields.length && fields[prefix]!.list) prefix++;
    if (prefix > 0) this.listFieldPrefixes.set(fields, prefix);
    if (prefix === fields.length) return;
    let previous: number | undefined;
    if (fields.length >= 64 && !this.editedFieldIndexes.has(fields)) {
      let index = this.fieldKeyIndexes.get(fields);
      if (!index) {
        index = new FieldKeyIndex();
        this.fieldKeyIndexes.set(fields, index);
      }
      previous = index.first(fields, field);
    }
    previous ??= fields.findIndex(candidate => sameFieldKey(candidate, field));
    const old = pending.fields[previous];
    // Cross-spelling recovery consumes only the exact original zero slot.
    // Ordinary duplicate writes can encode a different hash allocation/order.
    const mixedSpelling = old && (old.name !== undefined) !== (field.name !== undefined);
    const reservation = pending.templateKey !== undefined && literalFieldName(field) === pending.templateKey &&
      pending.fields.length === 1 && pending.nested.length === 0 && old?.value.kind === "literal" && old.value.value === 0;
    if (old && !old.list && isPureValue(old.value) && (!mixedSpelling || reservation)) {
      pending.fields.splice(previous, 1);
      pending.elidedStore = true;
      this.stableFieldPrefixes.delete(pending.fields);
      // The array can now shift repeatedly. Fall back instead of rebuilding
      // the full index on every subsequent duplicate write.
      this.fieldKeyIndexes.delete(fields);
      this.editedFieldIndexes.add(fields);
      // Replace entries rather than mutate them: speculative rollback
      // snapshots share these records with the active builder.
      if (pending.nested.length) pending.nested = pending.nested.map(nested =>
        nested.before > previous ? { ...nested, before: nested.before - 1 } : nested);
    }
  }

  private dupTableFields(index: number): TableField[] {
    const constant = this.proto.constants[index];
    if (!constant) {
      return [];
    }
    if (constant.kind === "table") {
      // The VM loader initializes key-only template slots to numeric zero.
      // Retain the exact single slot if construction is interrupted: dropping
      // it changes both an early field read and subsequent hash reallocation.
      if (constant.keys.length === 1) {
        const key = this.proto.constants[constant.keys[0]!];
        if (key?.kind === "string") return [{ ...(isValidIdentifier(key.value) ? { name: key.value } : { key: lit(key.value) }), value: lit(0) }];
      }
      // Recovering larger templates needs their complete allocation/layout
      // proof; the bounded single-slot recovery does not expand to those.
      return [];
    }
    if (constant.kind === "tableWithConstants") {
      return constant.entries.flatMap(({ key, value }) => {
        const name = this.proto.constants[key];
        if (name?.kind === "string") {
          return [{ name: name.value, value: this.constantExpr(value) }];
        }
        return [];
      });
    }
    return [];
  }

  // ------------------------------------------------------------ definitions

  /** The compiler can record a dead local at the boundary after an effectful
   * single-result initializer without giving it a live range. This is a name
   * for the declaration, not for another definition of the reused register. */
  private immediateDeadLocal(register: number, insn: DecodedInstruction): string | undefined {
    if (this.inDryRun || !this.proto.lineInfo || !this.proto.locals.length ||
        (insn.opcode !== Opcode.GETIMPORT &&
          (!(insn.opcode === Opcode.CALL || insn.opcode === Opcode.CALLFB) || insn.call?.resultCount !== 1))) return;
    const raw = normalizationSource(this.proto);
    const pc = insn.originalPc ?? insn.pc;
    const index = firstInstructionAtOrAfter(raw.instructions, pc);
    const init = raw.instructions[index];
    if (!init || init.pc !== pc || init.opcode !== insn.opcode ||
        init.defs.length !== 1 || init.defs[0] !== register) return;
    const boundary = init.pc + init.width;
    const labels = raw.locals.filter(l => l.register === register && l.startPc <= boundary && l.endPc >= boundary);
    const label = labels[0];
    if (!label || labels.length !== 1 || label.startPc !== boundary || label.endPc !== boundary ||
        label.name === "_" || !isValidIdentifier(label.name)) return;
    return label.name;
  }

  private define(register: number, expression: Expression, insn: DecodedInstruction, forceLocal = false, mergedName?: string): Statement[] {
    // A forwarded open pack cannot be materialized in a single local: doing
    // so silently truncates it. Its consumer supplies the list context.
    if (!forceLocal && (insn.call?.resultCount === "multret" ||
        (insn.opcode === Opcode.GETVARARGS && insn.b === 0))) {
      this.env.set(register, { expression, pinned: false });
      return [];
    }
    const sourceLocal = this.parallelLocals.get(`${insn.pc}:${register}`);
    const uses = this.useCount(register, insn.pc);
    const liveAcrossBlocks = this.usedOutsideBlock(register, insn);
    const debug = sourceLocal?.name ?? debugNameAt(this.proto, register, insn.pc + insn.width) ??
      (uses === 0 && !liveAcrossBlocks ? this.immediateDeadLocal(register, insn) : undefined);
    const debugDeclaration = sourceLocal && {prototypeId: this.proto.id, startPc: sourceLocal.startPc,
      endPc: sourceLocal.endPc, register: sourceLocal.register};
    const definition = {prototypeId: this.proto.id, pc: insn.originalPc ?? insn.pc, register, debugName: debug};
    const phi = mergedName ?? this.phiBinding(register, insn, sourceLocal?.startPc);
    const envBind = this.env.get(register);
    if (envBind?.forwardRef && envBind.name) {
      const nilLiteral = isNilLiteral(expression);
      const aliases = this.snapshotRegisterAliases(register, envBind.name);
      this.env.set(register, { name: envBind.name, expression: ident(envBind.name), pinned: true, nilLiteral, forwardRef: true });
      return [...aliases, { kind: "assign", targets: [ident(envBind.name)], values: [expression] }];
    }
    // A literal nil has no identity worth keeping in a local: only a debug
    // name or a phi (real variable slot) pins it.
    const nilLiteral = isNilLiteral(expression);
    const refCaptured = this.willBeRefCaptured(register, insn.pc);
    const canHaveEffects =
      expression.kind !== "literal" &&
      expression.kind !== "vararg" &&
      expression.kind !== "function-expr" &&
      (expression.kind !== "identifier" ||
        insn.opcode === Opcode.GETGLOBAL ||
        insn.opcode === Opcode.GETIMPORT);
    // A bare global or literal in a register of its own says nothing: the
    // compiler folds such a local away, and its consumer reads it either way.
    const declared = expression.kind !== "identifier" && expression.kind !== "literal" &&
      this.readAsDeclaredLocal(register, insn);
    const preserveLookupOrder = this.comparisonLookupOrderNeedsSnapshot(register, insn) ||
      this.captureLookupOrderNeedsSnapshot(register, insn) ||
      this.lookupAfterMaterializedGuardNeedsSnapshot(register, insn) ||
      this.callBeforeForwardedRefRead(register, insn);
    const pin =
      preserveLookupOrder ||
      forceLocal ||
      Boolean(debug) ||
      refCaptured ||
      declared ||
      (uses > 0 && (canHaveEffects || expression.kind === "identifier") &&
        this.crossesStatementBeforeUse(register, insn, expression)) ||
      (!nilLiteral && (uses > 1 || liveAcrossBlocks)) ||
      this.isEscaping(expression) ||
      phi !== undefined;
    if (pin) {
      const preferred = debug ?? (nilLiteral && refCaptured ? this.futureClosureHint(register, insn.pc) : undefined)
        ?? nameHint(expression) ?? "value";
      if (
        expression.kind === "identifier" &&
        expression.name === preferred &&
        !forceLocal &&
        !this.moveReadsOpenCell(insn) &&
        !debug &&
        phi === undefined &&
        !refCaptured &&
        insn.opcode !== Opcode.GETGLOBAL && insn.opcode !== Opcode.GETIMPORT
      ) {
        this.env.set(register, { name: preferred, expression, pinned: true, alias: true });
        return [];
      }
      const existing = phi;
      if (existing) {
        if (!this.isDeclaredInScope(existing)) {
          this.declareInScope(existing);
          this.env.set(register, { name: existing, expression: ident(existing), pinned: true, nilLiteral });
          if (sourceLocal) this.allocator.markDeclared(existing);
          return [{ kind: "local", names: [existing], values: [expression], debugDeclaration, definition, ...(preserveLookupOrder ? { preserveEvaluationOrder: true } : {}) }];
        }
        const aliases = this.snapshotRegisterAliases(register, existing);
        this.env.set(register, { name: existing, expression: ident(existing), pinned: true, nilLiteral });
        return [...aliases, { kind: "assign", targets: [ident(existing)], values: [expression] }];
      }
      const name = nilLiteral && refCaptured && this.futureClosureHint(register, insn.pc, true) === preferred
        ? this.allocator.claim(preferred)
        : debug ? this.allocator.take(debug) : this.allocator.reserve(preferred);
      this.declareInScope(name);
      this.env.set(register, { name, expression: ident(name), pinned: true, nilLiteral });
      if (sourceLocal) this.allocator.markDeclared(name);
      return [{ kind: "local", names: [name], values: [expression], debugDeclaration, definition, ...(preserveLookupOrder ? { preserveEvaluationOrder: true } : {}) }];
    }
    if (expression.kind === "identifier" && (insn.opcode === Opcode.GETGLOBAL || insn.opcode === Opcode.GETIMPORT)) {
      this.deferredGlobalReads.add(expression);
    }
    this.env.set(register, { name: undefined, expression, pinned: false, nilLiteral: isNilLiteral(expression) });
    // Even if no subsequent instruction reads this register, its evaluation
    // may still call a metamethod, access a dynamic global, or raise an error.
    // Dropping a dead MUL/ADD/GETTABLE/GETGLOBAL changes program behavior:
    // emit a discard binding that preserves the original evaluation point.
    // The expression-stmt AST form cannot hold arbitrary arithmetic in Luau.
    if (uses === 0 && !liveAcrossBlocks && !this.inDryRun && canHaveEffects) {
      // A recovered source binding may itself be named "_". Do not let
      // our synthetic discard intercept subsequent reads of that binding.
      const discard = this.allocator.isUsed("_") ? this.allocator.reserve("_") : "_";
      return [{ kind: "local", names: [discard], values: [expression] }];
    }
    return [];
  }

  /** Keep this native lookup between an already materialized comparison
   * and a second guard using the comparison. Otherwise folding the callee,
   * followed by the prior comparison, can switch their evaluation order. */
  private lookupAfterMaterializedGuardNeedsSnapshot(register: number, definition: DecodedInstruction): boolean {
    if (definition.opcode !== Opcode.GETGLOBAL && definition.opcode !== Opcode.GETIMPORT) return false;
    const home = this.ir.cfg.blockOfPc.get(definition.pc);
    if (home === undefined) return false;
    const block = this.ir.cfg.blocks[home]!, test=block.instructions.at(-1);
    if (!test || (test.opcode !== Opcode.JUMPIF && test.opcode !== Opcode.JUMPIFNOT) ||
        test.a === register || block.predecessors.length !== 2 ||
        block.instructions.some(i=>i.defs.includes(test.a) &&
          !(i.opcode===Opcode.MOVE && i.a===test.a && i.b===test.a))) return false;
    const [a,b]=block.predecessors.map(id=>this.ir.cfg.blocks[id]!);
    if (!a || !b || a.instructions.length!==1 || b.instructions.length!==1 ||
        a.predecessors.length!==1 || b.predecessors.length!==1 ||
        a.predecessors[0]!==b.predecessors[0]) return false;
    const x=a.instructions[0]!,y=b.instructions[0]!;
    const prior=this.ir.cfg.blocks[a.predecessors[0]!]!.instructions.at(-1);
    return x.opcode===Opcode.LOADB && y.opcode===Opcode.LOADB && x.a===test.a &&
      y.a===test.a && x.b!==y.b && prior!==undefined &&
      (prior.opcode===Opcode.JUMPIFLT || prior.opcode===Opcode.JUMPIFLE ||
       prior.opcode===Opcode.JUMPIFNOTLT || prior.opcode===Opcode.JUMPIFNOTLE ||
       prior.opcode===Opcode.JUMPIFEQ || prior.opcode===Opcode.JUMPIFNOTEQ);
  }

  private lookupBeforeGuardUse(instructions: readonly DecodedInstruction[], register: number): boolean {
    let read = false;
    for (const i of instructions) {
      if (isFastCall(i.opcode)) continue;
      if (i.uses.includes(register)) return read;
      if (i.defs.includes(register)) return false;
      if (i.opcode === Opcode.GETGLOBAL || i.opcode === Opcode.GETIMPORT) read = true;
    }
    return false;
  }

  /** CAPTURE VAL copies the existing value, not a lookup performed when the
   * closure is emitted. Don't sink a global initializer past another read. */
  private captureLookupOrderNeedsSnapshot(register: number, definition: DecodedInstruction): boolean {
    if (definition.opcode !== Opcode.GETGLOBAL && definition.opcode !== Opcode.GETIMPORT) return false;
    const home = this.ir.cfg.blockOfPc.get(definition.pc);
    if (home === undefined) return false;
    const code = this.ir.cfg.blocks[home]!.instructions;
    const start = firstInstructionAtOrAfter(code, definition.pc + 1);
    let read = false;
    for (let k = start; k < code.length && k < start + 128; k++) {
      const i = code[k]!;
      if (isFastCall(i.opcode)) continue;
      if (i.opcode === Opcode.CAPTURE && i.capture?.type === CaptureType.VAL && i.capture.source === register) return read;
      if (i.uses.includes(register) || i.defs.includes(register)) return false;
      if (i.opcode === Opcode.GETGLOBAL || i.opcode === Opcode.GETIMPORT) read = true;
    }
    return false;
  }

  /** A MOVE from an open REF cell is frozen if it is forwarded by another
   * MOVE. That local is emitted immediately: a pending call may mutate the
   * cell, so its result must be materialized before the snapshot. */
  private callBeforeForwardedRefRead(register: number, definition: DecodedInstruction): boolean {
    if (definition.call?.resultCount !== 1) return false;
    const home = this.ir.cfg.blockOfPc.get(definition.pc);
    if (home === undefined) return false;
    const code = this.ir.cfg.blocks[home]!.instructions;
    const first = firstInstructionAtOrAfter(code, definition.pc + 1);
    for (let i = first; i < code.length && i < first + 16; i++) {
      const copy = code[i]!;
      if (isFastCall(copy.opcode)) continue;
      if (copy.uses.includes(register) || copy.defs.includes(register) || copy.call) return false;
      if (copy.a === copy.b || !this.moveReadsOpenCell(copy)) continue;
      const forward = code[i + 1];
      if (forward?.opcode === Opcode.MOVE && forward.b === copy.a && forward.a !== copy.a) return true;
    }
    return false;
  }

  /** Don't sink a fixed-result call into a condition after the VM's
   * later lookup of the containing call's callee. A later call in this
   * same block already materializes the first call and may be a valid
   * ordered comparison operand rather than an intervening callee. */
  private comparisonLookupOrderNeedsSnapshot(register: number, definition: DecodedInstruction): boolean {
    if ((definition.opcode !== Opcode.CALL && definition.opcode !== Opcode.CALLFB) ||
        definition.call?.resultCount !== 1) return false;
    const home = this.ir.cfg.blockOfPc.get(definition.pc);
    if (home === undefined) return false;
    const code = this.ir.cfg.blocks[home]!.instructions;
    const comparison = code.at(-1);
    if (!comparison || !isCompare(comparison.opcode) || !comparison.uses.includes(register)) return false;
    let laterLookup = false;
    for (let i = firstInstructionAtOrAfter(code, definition.pc + 1); i < code.length - 1; i++) {
      const next = code[i]!;
      if (isFastCall(next.opcode)) continue;
      if (next.call || next.defs.includes(register) || next.uses.includes(register)) return false;
      if (next.opcode === Opcode.GETGLOBAL || next.opcode === Opcode.GETIMPORT ||
          next.opcode === Opcode.GETTABLEKS || next.opcode === Opcode.GETTABLE ||
          next.opcode === Opcode.GETTABLEN) laterLookup = true;
    }
    return laterLookup;
  }

  /** Luau compiles > or >= by reversing VM operand slots, without changing
   * the source evaluation order. When both operands are consecutive dynamic
   * reads, spelling that relation keeps their read and metamethod order. */
  private nativeRelationReadsReversed(insn: DecodedInstruction): boolean {
    if (insn.opcode !== Opcode.JUMPIFLT && insn.opcode !== Opcode.JUMPIFNOTLT &&
        insn.opcode !== Opcode.JUMPIFLE && insn.opcode !== Opcode.JUMPIFNOTLE) return false;
    const home = this.ir.cfg.blockOfPc.get(insn.pc);
    if (home === undefined || insn.aux === undefined || insn.aux === insn.a) return false;
    const code = this.ir.cfg.blocks[home]!.instructions;
    const at = firstInstructionAtOrAfter(code, insn.pc);
    const right = code[at-2], left = code[at-1], prefix = code[at-3];
    const lookup = (x: DecodedInstruction | undefined, result: number): boolean => !!x && x.a===result &&
      (x.opcode===Opcode.GETIMPORT || x.opcode===Opcode.GETGLOBAL || x.opcode===Opcode.GETTABLEKS ||
       x.opcode===Opcode.GETTABLEN || x.opcode===Opcode.GETTABLE || x.opcode===Opcode.GETUPVAL);
    if (lookup(right,insn.aux) && lookup(left,insn.a)) return !left!.uses.includes(insn.aux);
    // O0 lowers an import to a root read and a property read. Those two
    // instructions are also consecutive and write/consume the same slot.
    return lookup(prefix,insn.aux) && right?.opcode===Opcode.GETGLOBAL && right.a===insn.a &&
      left?.opcode===Opcode.GETTABLEKS && left.a===left.b && left.a===insn.a &&
      !left.uses.includes(insn.aux);
  }

  /** Whether the next reader of this definition takes it as an operand from
   * below its own destination. A temporary is evaluated in the destination
   * or above it; a value read from below has a register the source declared. */
  private readAsDeclaredLocal(register: number, definition: DecodedInstruction): boolean {
    const home = this.ir.cfg.blockOfPc.get(definition.pc);
    if (home === undefined) return false;
    const instructions = this.ir.cfg.blocks[home]!.instructions;
    for (let i = firstInstructionAtOrAfter(instructions, definition.pc + 1); i < instructions.length; i++) {
      const next = instructions[i]!;
      if (isFastCall(next.opcode)) continue;
      if (next.uses.includes(register) && !isFakeUse(next.opcode)) {
        return isOperandInstruction(next.opcode) && next.defs.length > 0 && next.defs.every(target => register < target);
      }
      if (next.defs.includes(register)) return false;
    }
    return false;
  }

  /** A single private argument access can stay behind a native callee
   * lookup without a separate statement. Require one straight fixed call,
   * no independently observable argument lane, and one ordered access path. */
  private isDirectLookupArgument(register: number, definition: DecodedInstruction,
    instructions: readonly DecodedInstruction[]): boolean {
    const start = firstInstructionAtOrAfter(instructions, definition.pc + 1);
    let lane: number | undefined;
    let laneDef: DecodedInstruction | undefined;
    let hasField = false;
    for (let k=start; k<instructions.length && k<start+16; k++) {
      const i = instructions[k]!;
      if (i.opcode===Opcode.CALL || i.opcode===Opcode.CALLFB) {
        return hasField && lane!==undefined && laneDef!==undefined && i.a===register &&
          i.b>1 && lane>i.a && lane<i.a+i.b &&
          this.useCount(lane,laneDef.pc)===1 && !this.usedOutsideBlock(lane,laneDef) &&
          !debugNameAt(this.proto,lane,laneDef.pc + laneDef.width) &&
          !this.willBeRefCaptured(lane,laneDef.pc);
      }
      if (i.uses.includes(register) || i.defs.includes(register)) return false;
      if (i.opcode===Opcode.GETGLOBAL || i.opcode===Opcode.GETIMPORT) {
        if (lane!==undefined || i.a<=register) return false;
        lane=i.a; laneDef=i;
      } else if (i.opcode===Opcode.GETTABLEKS || i.opcode===Opcode.GETTABLEN) {
        if (lane!==undefined && (lane!==i.a || lane!==i.b)) return false;
        if (i.a<=register || (laneDef && this.useCount(lane!,laneDef.pc)!==1)) return false;
        lane=i.a; laneDef=i; hasField=true;
      } else if (i.opcode!==Opcode.NOP && i.opcode!==Opcode.LOADK && i.opcode!==Opcode.LOADN &&
          i.opcode!==Opcode.LOADNIL && i.opcode!==Opcode.LOADB && i.opcode!==Opcode.MOVE) return false;
      else if (lane!==undefined && (i.uses.includes(lane) || i.defs.includes(lane))) return false;
    }
    return false;
  }

  /** A merged register value may lose its assignable REF marker even
   * though callbacks on a reaching path still own the lexical cell. Take
   * copies at the native read, but don't grant the register write ownership. */
  private moveReadsOpenCell(insn: DecodedInstruction): boolean {
    if (insn.opcode !== Opcode.MOVE) return false;
    const b = this.env.get(insn.b);
    if (b?.forwardRef) return true;
    if (!b?.pinned || b.alias || !b.name || !this.refCells.has(b.name) ||
        !this.isDeclaredInScope(b.name)) return false;
    const home = this.ir.cfg.blockOfPc.get(insn.pc);
    return home !== undefined && !this.noOpenCellsAtPrep(home, insn.pc, insn.b, true);
  }

  /** Keep evaluation before statements that cannot become part of its consumer. */
  private crossesStatementBeforeUse(register: number, definition: DecodedInstruction, expression?: Expression): boolean {
    const copiedCell = this.moveReadsOpenCell(definition) ||
      (definition.opcode === Opcode.GETUPVAL && this.captures.get(definition.b)?.mutable);
    const dependencies = new Set<string>();
    const deferredEffect = effectOf(definition);
    let invokesUserCode = deferredEffect === "call" || deferredEffect === "table-read" || deferredEffect === "metamethod";
    const collect = (value: unknown): void => {
      if (!value || typeof value !== "object") return;
      const node = value as {kind?: string; name?: string; op?: string};
      if (node.kind === "function-expr") return;
      if (node.kind === "call" || node.kind === "method-call" || node.kind === "property" || node.kind === "index" ||
          (node.kind === "binary" && node.op !== "and" && node.op !== "or") ||
          (node.kind === "unary" && node.op !== "not")) invokesUserCode = true;
      if (node.kind === "identifier" && node.name) dependencies.add(node.name);
      Object.values(value).forEach(collect);
    };
    collect(expression);
    const home = this.ir.cfg.blockOfPc.get(definition.pc);
    if (home === undefined) {
      return false;
    }
    const instructions = this.ir.cfg.blocks[home]!.instructions;
    for (let i = firstInstructionAtOrAfter(instructions, definition.pc + 1); i < instructions.length; i++) {
      const next = instructions[i]!;
      if (isFastCall(next.opcode)) {
        continue;
      }
      if (next.uses.includes(register) ||
          (next.call?.argumentCount === "multret" && register > next.a) ||
          (next.opcode === Opcode.RETURN && next.b === 0 && register >= next.a)) {
        // Another MOVE can carry the copy well beyond this first use.
        return Boolean(copiedCell && next.opcode === Opcode.MOVE);
      }
      if (next.defs.includes(register)) {
        return false;
      }
      // A pure bytecode write can mutate a lexical phi used by this deferred
      // expression. Snapshot the operands before that write, even for LOADN.
      if (next.defs.some(slot => {
        const name = this.env.get(slot)?.name;
        return name !== undefined && dependencies.has(name);
      })) return true;
      // Both __index and arithmetic metamethods can change the state observed
      // by the next independent operation, just like an explicit function call.
      const nextEffect = effectOf(next);
      // MOVE snapshots an open REF cell. A call or metamethod can mutate
      // that cell without an explicit bytecode write to its register.
      if ((invokesUserCode || copiedCell) && (nextEffect === "call" || nextEffect === "table-read" || nextEffect === "metamethod")) return true;
      // A lookup can be observable and can return a value changed by
      // an independent call, table access, or overloaded arithmetic.
      // Preserve the earlier read even if its eventual consumer is a call.
      if (deferredEffect === "global-read" &&
          (nextEffect === "call" || nextEffect === "metamethod" ||
           (nextEffect === "table-read" && !this.isDirectLookupArgument(register, definition, instructions)))) return true;
      // An independent call can later be materialized before this deferred
      // value (e.g. an inlined constructor argument). Only a direct consumer
      // may nest it; that case returned above when checking register uses.
      // Discarded/multiple results also force non-call reads to be captured.
      if (nextEffect === "mutation" ||
          (next.call && (next.call.resultCount === 0 ||
            (typeof next.call.resultCount === "number" && next.call.resultCount > 1)))) {
        return true;
      }
    }
    return false;
  }

  private usedOutsideBlock(register: number, insn: DecodedInstruction): boolean {
    return this.definitionUseInfo(register, insn.pc).outsideBlock;
  }

  /** A closed numeric proof for VM arithmetic specializations. Unknown reads,
   * calls, phis and reference-captured slots cannot exclude metamethods. */
  private immediateNumericValue(value: number | undefined, readPc: number, seen = new Set<number>()): number | undefined {
    if (value === undefined || seen.has(value) || seen.size >= 12) return undefined;
    const numeric = (index: number) => {
      const constant = this.proto.constants[index];
      return constant?.kind === "number" ? constant.value : undefined;
    };
    if (value < 0) return numeric(-value - 1);
    const definition = this.ir.ssa.values[value];
    if (!definition || this.referenceCaptureCanReach(definition.register, readPc)) return undefined;
    seen.add(value);
    const op = definition.op;
    if (op.kind === "immediate" && typeof op.value === "number") return op.value;
    if (op.kind === "constant") return numeric(op.constantIndex);
    if (op.kind === "move") return this.immediateNumericValue(op.source, definition.pc, seen);
    return undefined;
  }

  private isKnownNumber(value: number | undefined, readPc: number, seen = new Set<number>()): boolean {
    if (value === undefined || seen.has(value) || seen.size >= 32) return false;
    if (value < 0) return this.proto.constants[-value - 1]?.kind === "number";
    const definition = this.ir.ssa.values[value];
    if (!definition || this.referenceCaptureCanReach(definition.register, readPc)) return false;
    seen = new Set(seen).add(value);
    const op = definition.op;
    if (op.kind === "immediate") return typeof op.value === "number";
    if (op.kind === "constant") return this.proto.constants[op.constantIndex]?.kind === "number";
    if (op.kind === "move") return this.isKnownNumber(op.source, definition.pc, seen);
    if (op.kind === "unary" && op.op === "-") return this.isKnownNumber(op.operand, definition.pc, seen);
    return op.kind === "binary" && ["+", "-", "*", "/", "%", "^", "//"].includes(op.op) &&
      this.isKnownNumber(op.left, definition.pc, seen) && this.isKnownNumber(op.right, definition.pc, seen);
  }

  private referenceCaptureCanReach(register: number, readPc: number): boolean {
    const target = this.ir.cfg.blockOfPc.get(readPc);
    for (const insn of this.proto.instructions) {
      if (insn.capture?.type !== CaptureType.REF || insn.capture.source !== register) continue;
      const start = this.ir.cfg.blockOfPc.get(insn.pc);
      if (start === target && insn.pc < readPc) return true;
      // Include loop backedges: a capture later in layout may have happened
      // in a previous iteration. A later unrelated reuse of the slot cannot
      // invalidate an earlier numeric value if no CFG path returns to it.
      const pending = [...(start === undefined ? [] : this.ir.cfg.blocks[start]!.successors)];
      const seen = new Set<number>();
      while (pending.length > 0) {
        const current = pending.pop()!;
        if (current === target) return true;
        if (seen.has(current)) continue;
        seen.add(current);
        pending.push(...this.ir.cfg.blocks[current]!.successors);
      }
    }
    return false;
  }

  /** Conservatively find body reads, including returning arms outside the
   * natural loop. A shuffled follow may precede its header in physical PC
   * order; that cannot make two live iterator results the same `_` binding. */
  private registersReadInLoopRegion(loop: NaturalLoop): Set<number> {
    const used = new Set<number>(), seen = new Set<number>();
    const follow = this.loopFollow(loop), pending = [loop.header];
    while (pending.length > 0) {
      const id = pending.pop()!;
      if (id === follow || seen.has(id)) continue;
      seen.add(id);
      const basic = this.ir.cfg.blocks[id];
      if (!basic || basic.unreachable) continue;
      for (const insn of basic.instructions) {
        if (!isFakeUse(insn.opcode)) for (const register of insn.uses) used.add(register);
      }
      pending.push(...basic.successors);
    }
    return used;
  }

  private openTails?: ReadonlyMap<number, number>;

  private atFixedOpenArgument(insn: DecodedInstruction, register: number): boolean {
    if (insn.call?.argumentCount !== "multret" || register <= insn.a) return false;
    const tail = (this.openTails ??= openTailsAt(this.proto.instructions)).get(insn.pc);
    // Even with no results in the pack, the scalar arguments below its
    // proved base are present. The decoded operand list only knows A and A+1.
    return tail !== undefined && register < tail;
  }

  private useCount(register: number, fromPc: number): number {
    return this.definitionUseInfo(register, fromPc).count;
  }

  /** Propagate up to three distinct reader identities backward. Any
   * predecessor of a saturated block either acquires three identities or
   * already has three. Three is enough even when the caller excludes home. */
  private indexDefinitionReads(register: number, byBlock: Map<number, BlockRegisterUse>): Int32Array {
    const blocks = this.ir.cfg.blocks;
    const slots = new Int32Array(blocks.length * 3);
    const queue = new Int32Array(slots.length);
    let head = 0, tail = 0;
    for (const block of blocks) {
      if (block.unreachable) continue;
      let use = byBlock.get(block.id);
      if (!use) {
        use = this.scanRegisterUse(register, block.instructions, 0);
        byBlock.set(block.id, use);
      }
      if (use.count > 0) {
        const cell = block.id * 3;
        slots[cell] = block.id + 1;
        queue[tail++] = cell;
      }
    }
    while (head < tail) {
      const cell = queue[head++]!;
      const witness = slots[cell]!;
      for (const previous of blocks[Math.floor(cell / 3)]!.predecessors) {
        if (byBlock.get(previous)?.firstWrite !== Infinity) continue;
        const end = previous * 3 + 3;
        for (let next = end - 3; next < end; next++) {
          if (slots[next] === witness) break;
          if (slots[next] === 0) {
            slots[next] = witness;
            queue[tail++] = next;
            break;
          }
        }
      }
    }
    return slots;
  }

  /** Follow this definition until a real overwrite on each executable path.
   * Physical instruction order cannot describe a value's lifetime after block
   * permutation. Cache the immutable CFG query across speculative walks. */
  private definitionUseInfo(register: number, fromPc: number): DefinitionUse {
    // Bytecode register IDs occupy one byte. A uint32 PC times 256 is
    // still exactly representable; keep the general key for other values.
    const key = (register & 0xff) === register && (fromPc >>> 0) === fromPc
      ? fromPc * 256 + register : `${register}:${fromPc}`;
    const cached = this.definitionUses.get(key);
    if (cached) return cached;
    const home = this.ir.cfg.blockOfPc.get(fromPc);
    let count = 0;
    let outsideBlock = false;
    const start = home === undefined ? undefined : this.ir.cfg.blocks[home];
    if (home !== undefined && start && !start.unreachable) {
      const suffix = this.scanRegisterUse(register, start.instructions, fromPc + 1);
      count = suffix.count;
      const pending = suffix.firstWrite === Infinity ? [...start.successors] : [];
      const byBlock = this.blockRegisterUses.get(register) ?? new Map<number, BlockRegisterUse>();
      this.blockRegisterUses.set(register, byBlock);
      const blocks = this.ir.cfg.blocks.length;
      const work = this.definitionWalkWork.get(register) ?? 0;
      let indexed = pending.length ? this.definitionReadWitnesses.get(register) : undefined;
      if (!indexed && pending.length && blocks >= 128 &&
          blocks <= this.definitionWitnessBudget && work >= blocks * 2) {
        indexed = this.indexDefinitionReads(register, byBlock);
        this.definitionReadWitnesses.set(register, indexed);
        this.definitionWitnessBudget -= blocks;
      }
      if (indexed) {
        // Before saturation this union is exact. After saturation it has
        // enough distinct readers for count >= 2 even if home contributes 0.
        let first = -1, sawHome = false;
        for (const next of pending) {
          for (let i = next * 3; i < next * 3 + 3 && indexed[i]; i++) {
            const id = indexed[i]! - 1;
            const use = byBlock.get(id)!;
            if (id === home && !sawHome) {
              sawHome = true;
              // The full walk starts home again at its head. Account for
              // overlapping suffix reads exactly once, even on many paths.
              count += use.count - (use.firstWrite > fromPc ? suffix.count : 0);
            } else if (id !== home && id !== first) {
              count += use.count;
              outsideBlock = true;
              first = id;
            }
            if (count >= 2 && outsideBlock) break;
          }
          if (count >= 2 && outsideBlock) break;
        }
        const result = definitionSummary(Math.min(count, 2), outsideBlock);
        this.definitionUses.set(key, result);
        return result;
      }
      // A CFG query is synchronous and never calls this query recursively.
      // Use fresh stamps on dense block IDs instead of allocating a Set for
      // each definition. A later query must start with no previous visits.
      const visited = pending.length
        ? (this.definitionVisitMarks ??= new Uint32Array(this.ir.cfg.blocks.length))
        : undefined;
      let epoch = this.definitionVisitEpoch;
      if (visited) {
        epoch = (epoch + 1) >>> 0;
        if (epoch === 0) {
          visited.fill(0);
          epoch = 1;
        }
        this.definitionVisitEpoch = epoch;
      }
      let visits = 0;
      while (pending.length && visited) {
        const id = pending.pop()!;
        const basic = this.ir.cfg.blocks[id];
        if (!basic || visited[id] === epoch) continue;
        visited[id] = epoch;
        if (basic.unreachable) continue;
        visits++;
        let use = byBlock.get(id);
        if (!use) {
          use = this.scanRegisterUse(register, basic.instructions, 0);
          byBlock.set(id, use);
        }
        // A revisited home starts at its head, not after the definition.
        // If its first write is after the original starting PC, this full
        // traversal also sees each consumer already counted in the suffix.
        count += use.count - (id === home && use.firstWrite > fromPc ? suffix.count : 0);
        if (id !== home && use.count > 0) outsideBlock = true;
        if (use.firstWrite === Infinity) {
          for (const next of basic.successors) pending.push(next);
        }
      }
      if (visits && work < blocks * 2) this.definitionWalkWork.set(register, work + visits);
    }
    const result = definitionSummary(count, outsideBlock);
    this.definitionUses.set(key, result);
    return result;
  }

  private scanRegisterUse(
    register: number, instructions: readonly DecodedInstruction[], startPc: number,
  ): BlockRegisterUse {
    // Large linear blocks can have many independent definitions followed by
    // equally long operand windows. Index the immutable queries after the
    // first few uses; small and sparse blocks retain the direct scanner.
    if (instructions.length >= 1024 && register >= 0 && register < this.proto.maxStackSize) {
      if (this.registerUseIndexBudget > 0 && !this.registerUseIndexes.has(instructions)) {
        const requests = (this.registerUseQueries.get(instructions) ?? 0) + 1;
        this.registerUseQueries.set(instructions, requests);
        if (requests >= 8) {
          const index = indexRegisterUses(instructions, this.proto.maxStackSize, this.registerUseIndexBudget,
            insn => !isFakeUse(insn.opcode), insn => {
              if ((insn.opcode === Opcode.CALL || insn.opcode === Opcode.CALLFB) &&
                insn.b === 0 && !insn.uses.some(slot => slot > insn.a)) return this.proto.maxStackSize;
              if (insn.call?.argumentCount !== "multret") return undefined;
              return (this.openTails ??= openTailsAt(this.proto.instructions)).get(insn.pc);
            });
          this.registerUseIndexes.set(instructions, index);
          if (index) this.registerUseIndexBudget -= index.eventCount;
        }
      }
      const index = this.registerUseIndexes.get(instructions);
      if (index) return index.query(register, startPc);
    }
    let count = 0;
    for (let i = firstInstructionAtOrAfter(instructions, startPc); i < instructions.length; i++) {
      const insn = instructions[i]!;
      const reads = (insn.uses.includes(register) && !isFakeUse(insn.opcode)) ||
        this.atFixedOpenArgument(insn, register) ||
        ((insn.opcode === Opcode.CALL || insn.opcode === Opcode.CALLFB) &&
          insn.b === 0 && !insn.uses.some(slot => slot > insn.a) && register >= insn.a + 1);
      if (reads) {
        // Count the operand multiplicity before an instruction overwrites it.
        let operands = 0;
        for (const slot of insn.uses) if (slot === register) operands++;
        count += Math.max(1, operands);
      }
      if (insn.defs.includes(register)) return {count, firstWrite: insn.pc};
    }
    return {count, firstWrite: Infinity};
  }

  private phiBinding(register: number, insn: DecodedInstruction, declarationPc?: number): string | undefined {
    const home = this.ir.cfg.blockOfPc.get(insn.pc);

    if (home === undefined) {
      return undefined;
    }
    const existing = this.env.get(register);
    const loop = this.currentLoop();
    const carried = loop && (this.loopPhiNames.get(`${loop.header}:${register}`) ??
      this.loopPhiNames.get(`${loop.latch}:${register}`));
    const value = ssaDefAt(this.ir.ssa, home, insn.pc, register);
    // The last write feeds the backedge phi, but earlier read/modify/write
    // steps in the same iteration still update that lexical accumulator.
    // Debug names starting mid-iteration cannot create a new shadow cell.
    if (carried && existing?.name === carried && !existing.alias &&
        (insn.uses.includes(register) || (value !== undefined && this.dependsOnLoopPhi(value, loop!, register)))) return carried;
    const keys = value === undefined ? [] : this.phiInputs.get(value) ?? [];
    const established = keys.find(key => this.phiNames.has(key));
    // A debug local can begin at an intermediate write in the loop body.
    // The final SSA definition still belongs to the enclosing exit phi;
    // choosing that short-lived debug local would lose the exported value.
    if (established) return this.phiNameFor(established, register, insn.pc, insn.uses.includes(register));
    const debug = debugNameAt(this.proto, register, insn.pc + insn.width);
    if (debug && existing?.name === debug && !existing.alias && insn.uses.includes(register) &&
        ![...this.env].some(([slot, binding]) => slot !== register && binding.name === debug)) {
      return debug;
    }
    // Consult the actual SSA definition reaching a phi, including paths
    // through intervening blocks. An entry phi does not own later slot reuse.
    const key = keys[0];
    // A fresh definition feeding an as-yet unbound phi need not belong to
    // the old local in the same physical slot (e.g. a nested table followed
    // by a loop counter). Established phi families still keep their owner.
    if (key) {
      // A parallel local's initial write can precede its debug lifetime.
      // Only prefer that later source name when the fresh phi is inside the
      // same unique live interval; an inner write must not name an outer join.
      const phiBlock = /^phi:(\d+):/.exec(key);
      const joinPc = phiBlock ? this.ir.cfg.blocks[Number(phiBlock[1])]?.startPc : undefined;
      const opening = declarationPc ?? insn.pc + insn.width;
      const ranges = this.proto.locals.filter(l => l.register === register && l.startPc <= opening && l.endPc > opening);
      const label = ranges.length === 1 ? ranges[0] : undefined;
      const owned = normalizationSource(this.proto) === this.proto && joinPc !== undefined && label &&
        isValidIdentifier(label.name) && label.startPc === opening && joinPc >= opening && joinPc < label.endPc &&
        debugNameAt(this.proto, register, joinPc) === label.name &&
        // A competing register with exactly this name and window makes the
        // metadata unable to establish either lexical owner.
        !this.proto.locals.some(other => other.name === label.name && other.register !== register &&
          other.startPc === label.startPc && other.endPc === label.endPc);
      return this.phiNameFor(key, register, owned ? opening : insn.pc, insn.uses.includes(register));
    }
    return undefined;
  }

  /** Complex updates read the accumulator through temporary SSA definitions,
   * rather than directly in the final store. Follow only value dependencies;
   * the physical register by itself cannot establish lexical ownership. */
  private dependsOnLoopPhi(value: number, loop: NaturalLoop, register: number): boolean {
    const entries = new Set([loop.header, loop.latch].flatMap(blockId =>
      (this.ir.ssa.phis.get(blockId) ?? []).filter(phi => phi.register === register).map(phi => phi.value)));
    const pending = [value], visited = new Set<number>();
    while (pending.length > 0) {
      const current = pending.pop()!;
      if (entries.has(current)) return true;
      if (visited.has(current)) continue;
      visited.add(current);
      const op = this.ir.ssa.values[current]?.op;
      if (!op) continue;
      switch (op.kind) {
        case "move": pending.push(op.source); break;
        case "binary": pending.push(op.left, op.right); break;
        case "unary": case "length": pending.push(op.operand); break;
        case "concat": pending.push(...op.operands); break;
        case "phi": pending.push(...op.operands.map(operand => operand.value)); break;
      }
    }
    return false;
  }

  private redefinedInBlock(blockId: number, afterPc: number, register: number): boolean {
    for (const insn of this.ir.cfg.blocks[blockId]?.instructions ?? []) {
      if (insn.pc > afterPc && insn.defs.includes(register)) {
        return true;
      }
    }
    return false;
  }

  /** Whether a table field read from `register` would capture a mutable local
   * that is reassigned later in the same block (making the literal read the
   * final value instead of the one at the write). */
  private mutableFieldValue(register: number, insn: DecodedInstruction): boolean {
    if (this.readRegister(register, insn).kind !== "identifier") {
      return false;
    }
    const home = this.ir.cfg.blockOfPc.get(insn.pc);
    if (home === undefined) {
      return false;
    }
    let last = this.lastNonTableDefinition.get(home);
    if (!last) {
      last = new Map<number, number>();
      // NEWTABLE/DUPTABLE flush under fresh names, unlike other definitions.
      // Only the last remaining definition per register can answer this query.
      for (const other of this.ir.cfg.blocks[home]?.instructions ?? []) {
        if (other.opcode === Opcode.NEWTABLE || other.opcode === Opcode.DUPTABLE) continue;
        for (const output of other.defs) last.set(output, other.pc);
      }
      this.lastNonTableDefinition.set(home, last);
    }
    return (last.get(register) ?? -1) > insn.pc;
  }

  /** Fixed tuple producers can feed an outer join on only some result slots.
   * A branch-local shadow loses that value at the join. Keep the VM's single
   * parallel adjustment, including nil-filling and the original result order. */
  private emitFixedResultPhis(insn: DecodedInstruction, count: number, value: Expression, statements: Statement[]): boolean {
    const home = this.ir.cfg.blockOfPc.get(insn.pc);
    if (home === undefined || count < 1 || this.proto.locals.length > 0) return false;
    const slots = Array.from({length: count}, (_, i) => insn.a + i);
    if (slots.some(register => this.env.get(register)?.forwardRef)) return false;
    const owners = slots.map(register => {
      const id = ssaDefAt(this.ir.ssa, home, insn.pc, register);
      const keys = id === undefined ? [] : this.phiInputs.get(id) ?? [];
      return [...new Set(keys.flatMap(key => {
        const name = this.phiNames.get(key);
        return name && this.isDeclaredInScope(name) ? [name] : [];
      }))];
    });
    if (owners.every(names => !names.length) || owners.some(names => names.length > 1)) return false;
    const existing = owners.flat();
    if (new Set(existing).size !== existing.length) return false;
    const fresh: string[] = [];
    const targets = slots.map((register, i) => {
      const owner = owners[i]![0];
      if (!owner) {
        const name = this.bindLocal(register, insn.pc, i === 0 ? "first" : "value");
        fresh.push(name);
        return ident(name);
      }
      statements.push(...this.snapshotRegisterAliases(register, owner));
      this.bindPhi(register, owner, false);
      return ident(owner);
    });
    if (fresh.length > 0) statements.push({kind: "local", names: fresh, values: []});
    statements.push({kind: "assign", targets, values: [value]});
    return true;
  }

  private bindLocal(register: number, pc: number, role: string, provenName?:string): string {
    const debug = provenName ?? debugNameAt(this.proto, register, pc);
    const name = debug ? this.allocator.take(debug) : this.allocator.reserve(role);
    this.declareInScope(name);
    this.env.set(register, { name, expression: ident(name), pinned: true });
    return name;
  }

  private readRegister(register: number, insn?: DecodedInstruction): Expression {
    const binding = this.env.get(register);
    if (binding) {
      // The compiler evaluates a temporary in its consumer's destination or
      // above it. An operand below the destination already had a register of
      // its own: it is a local the source declared, however often it is read.
      if (binding.pinned && binding.name && insn && insn.defs.length > 0 && isOperandInstruction(insn.opcode) &&
          insn.defs.every(target => register < target)) {
        this.allocator.markDeclared(binding.name);
      }
      return cloneExpr(binding.expression);
    }
    // A normal-exit tail can outlive the lexical name used by the
    // iterator emitter. Recover only the exact dominating SSA value: a
    // known number or the declared lexical owner of a reaching phi. Do not
    // reuse a name from an open reference cell or guess a reaching value.
    const exhaustion = this.iteratorExhaustion;
    if (insn && exhaustion && register < exhaustion.base) {
      const home = this.ir.cfg.blockOfPc.get(insn.pc);
      const id = home !== exhaustion.entry ? undefined : ssaUseAt(this.ir.ssa, home, insn.pc, register);
      const value = id === undefined ? undefined : this.ir.ssa.values[id];
      if (value?.op.kind === "phi" && value.register === register && home !== undefined &&
          this.ir.dominators.dominates(value.block, home) &&
          (!this.referenceCaptureCanReach(register, insn.pc) || this.noOpenCellsAtPrep(home, insn.pc, register))) {
        const key = `phi:${value.block}:${register}`;
        const owner = this.phiNames.get(key);
        if (owner && this.declaredPhis.has(key) && this.isDeclaredInScope(owner)) return ident(owner);
      }
      const op = value?.op;
      const constant = op?.kind === "constant" ? this.proto.constants[op.constantIndex] : undefined;
      const number = op?.kind === "immediate" && typeof op.value === "number" ? op.value
        : constant?.kind === "number" ? constant.value : undefined;
      if (typeof number === "number" && value && home !== undefined &&
          this.ir.dominators.dominates(value.block, home) && !this.referenceCaptureCanReach(register, insn.pc))
        return lit(number);
    }
    const debug = insn ? debugNameAt(this.proto, register, insn.pc) : undefined;
    return ident(debug ?? `r${register}`);
  }

  // -------------------------------------------------------------- constants

  private constantExpr(index: number): Expression {
    const constant = this.proto.constants[index];
    if (!constant) {
      return lit(null);
    }
    if (constant.kind === "import") {
      return pathToExpr(constant.path);
    }
    if (constant.kind === "string") {
      return lit(constant.value);
    }
    if (constant.kind === "boolean") {
      return lit(constant.value);
    }
    if (constant.kind === "number") {
      return lit(constant.value);
    }
    if (constant.kind === "integer") {
      return lit(constant.value);
    }
    if (constant.kind === "nil") {
      return lit(null);
    }
    if (constant.kind === "vector") {
      return {
        kind: "call",
        callee: { kind: "property", object: ident("vector"), name: "create" },
        args: [lit(constant.x), lit(constant.y), lit(constant.z), lit(constant.w)],
        open: false,
      };
    }
    return lit(null);
  }

  private stringConstant(index: number): string | undefined {
    const constant = this.proto.constants[index];
    return constant?.kind === "string" ? constant.value : undefined;
  }

  private importExpr(index: number): Expression {
    const constant = this.proto.constants[index];
    if (constant?.kind === "import") {
      return pathToExpr(constant.path);
    }
    if (constant?.kind === "string") {
      return ident(constant.value);
    }
    return this.constantExpr(index);
  }

  // -------------------------------------------------------------- conditions

  private foldedThresholdCandidate?: boolean;

  private supportsFoldedThresholds():boolean {
    if (this.foldedThresholdCandidate!==undefined) return this.foldedThresholdCandidate;
    if (!this.proto.upvalueNames.length) return this.foldedThresholdCandidate=false;
    const raw=normalizationSource(this.proto);
    const tags=nativeUpvalueTypes(raw,this.module.typesVersion);
    const possible=new Set<number>();
    tags?.forEach((tag,index)=>{if (tag===2&&raw.upvalueNames[index]) possible.add(index);});
    if (!possible.size) return this.foldedThresholdCandidate=false;
    for (const i of raw.instructions) {
      if (i.opcode===Opcode.GETUPVAL||i.opcode===Opcode.SETUPVAL) possible.delete(i.b);
      if (i.capture?.type===CaptureType.UPVAL) possible.delete(i.capture.source);
    }
    return this.foldedThresholdCandidate=possible.size>0;
  }

  private conditionFrom(insn: DecodedInstruction, invert: boolean): Expression {
    let test: Expression;
    switch (insn.opcode) {
      case Opcode.JUMPIF:
        test = this.readRegister(insn.a, insn);
        break;
      case Opcode.JUMPIFNOT:
        test = this.readRegister(insn.a, insn);
        invert = !invert;
        break;
      case Opcode.JUMPIFEQ:
      case Opcode.JUMPIFNOTEQ:
      case Opcode.JUMPIFLT:
      case Opcode.JUMPIFLE:
      case Opcode.JUMPIFNOTLT:
      case Opcode.JUMPIFNOTLE:
        const relation = compareOp(insn.opcode);
        const reversed = this.nativeRelationReadsReversed(insn);
        const ordered = relation === "<" || relation === "<=";
        const operand = (register:number): Expression => {
          const expression = this.readRegister(register,insn);
          if (!ordered||expression.kind!=="literal"||
              typeof expression.value!=="number"||!Number.isFinite(expression.value)||!this.supportsFoldedThresholds()) return expression;
          const value=this.closureEffects.root(this.closureEffects.valueAt(insn,register));
          const definition=value===undefined?undefined:this.ir.ssa.values[value];
          const origin=definition?.instruction;
          if (!origin||origin.a!==register||definition.block!==this.ir.cfg.blockOfPc.get(insn.pc)||
              (origin.opcode!==Opcode.LOADN&&origin.opcode!==Opcode.LOADK&&origin.opcode!==Opcode.LOADKX)) return expression;
          return {...expression,nativeNumericThresholdSite:{ownerProtoId:this.proto.id,pc:insn.originalPc??insn.pc,
            register,loadPc:origin.originalPc??origin.pc}};
        };
        test = {
          kind: "binary",
          op: reversed ? (relation === "<" ? ">" : ">=") : relation,
          ...(reversed ? {nativeReadOrder:true} : {}),
          left: operand(reversed ? insn.aux! : insn.a),
          right: operand(reversed ? insn.a : (insn.aux ?? 0)),
        };
        if (
          insn.opcode === Opcode.JUMPIFNOTEQ ||
          insn.opcode === Opcode.JUMPIFNOTLT ||
          insn.opcode === Opcode.JUMPIFNOTLE
        ) {
          invert = !invert;
        }
        break;
      case Opcode.JUMPXEQKNIL:
        test = { kind: "binary", op: "==", left: this.readRegister(insn.a, insn), right: lit(null) };
        if (((insn.aux ?? 0) >>> 31) !== 0) {
          invert = !invert;
        }
        break;
      case Opcode.JUMPXEQKB:
        test = {
          kind: "binary",
          op: "==",
          left: this.readRegister(insn.a, insn),
          right: lit(((insn.aux ?? 0) & 1) !== 0),
        };
        if (((insn.aux ?? 0) >>> 31) !== 0) {
          invert = !invert;
        }
        break;
      case Opcode.JUMPXEQKN:
      case Opcode.JUMPXEQKS: {
        const right = this.constantExpr((insn.aux ?? 0) & 0xffffff);
        test = {
          kind: "binary",
          op: "==",
          left: this.readRegister(insn.a, insn),
          right: insn.opcode === Opcode.JUMPXEQKN && right.kind === "literal"
            ? { ...right, nativeNumberTestSite:{ownerProtoId:this.proto.id,pc:insn.originalPc??insn.pc} }
            : right,
        };
        if (((insn.aux ?? 0) >>> 31) !== 0) {
          invert = !invert;
        }
        break;
      }
      default:
        test = this.readRegister(insn.a, insn);
    }
    if (invert) {
      if (test.kind === "unary" && test.op === "not") {
        return test.argument;
      }
      return { kind: "unary", op: "not", argument: test };
    }
    return test;
  }

}

// --------------------------------------------------------------------- helpers

/** A fixed register result must not expand in the final slot of a Luau list. */
function singleValue(expression: Expression): Expression {
  return expression.kind === "call" || expression.kind === "method-call" || expression.kind === "vararg"
    ? { kind: "paren", expression }
    : expression;
}

function fallbackParam(index: number, total: number): string {
  if (total === 1) {
    return "value";
  }
  return ["value", "index", "count", "options"][index] ?? `arg${index}`;
}

/** `if n == 0 then return true/false` mutual recursion → isEven / isOdd. */
function peekPredicateName(child: Prototype): string | undefined {
  const instructions = child.instructions;
  if (instructions.length < 2 || child.numParams !== 1) {
    return undefined;
  }
  let comparesZero = false;
  let trueOnZero: boolean | undefined;
  for (const insn of instructions) {
    if (
      (insn.opcode === Opcode.JUMPXEQKN || insn.opcode === Opcode.JUMPIFEQ || insn.opcode === Opcode.JUMPXEQKB) &&
      insn.a === 0
    ) {
      comparesZero = true;
    }
    if (insn.opcode === Opcode.LOADB && trueOnZero === undefined) {
      trueOnZero = insn.b !== 0;
    }
  }
  if (!comparesZero || trueOnZero === undefined) {
    return undefined;
  }
  return trueOnZero ? "isEven" : "isOdd";
}

function pathToExpr(path: string[]): Expression {
  if (path.length === 0) {
    return ident("_");
  }
  let expr: Expression = ident(path[0]!);
  for (let i = 1; i < path.length; i++) {
    const part = path[i]!;
    expr = isValidIdentifier(part) ? { kind: "property", object: expr, name: part } : { kind: "index", table: expr, key: lit(part) };
  }
  return expr;
}

function cloneExpr(expression: Expression): Expression {
  return expression;
}

function nameHint(expression: Expression): string | undefined {
  if (expression.kind === "method-call") {
    return nameFromMethod(expression.name, expression.args) ?? nameFromProperty(expression.name);
  }
  if (expression.kind === "call") {
    if (expression.callee.kind === "identifier" && expression.callee.name === "require") {
      return nameFromModulePath(expression.args[0]);
    }
    if (expression.callee.kind === "identifier" && expression.callee.name === "select") {
      return "count";
    }
    if (expression.callee.kind === "property") {
      if (expression.callee.object.kind === "identifier" && expression.callee.object.name === "table" && expression.callee.name === "pack") {
        return "packed";
      }
      return nameFromMethod(expression.callee.name, expression.args);
    }
  }
  if (expression.kind === "property") {
    return nameFromProperty(expression.name) ?? (isValidIdentifier(expression.name) ? lowerIdent(expression.name) : undefined);
  }
  if (expression.kind === "identifier") {
    return expression.name;
  }
  return undefined;
}

function nameFromModulePath(expression: Expression | undefined): string | undefined {
  if (expression?.kind === "property" && isValidIdentifier(expression.name)) {
    return expression.name;
  }
  if (
    expression?.kind === "index" &&
    expression.key.kind === "literal" &&
    typeof expression.key.value === "string" &&
    isValidIdentifier(expression.key.value)
  ) {
    return expression.key.value;
  }
  return undefined;
}

function lowerIdent(name: string): string {
  if (name[0] && name[0] === name[0].toUpperCase()) {
    return name[0].toLowerCase() + name.slice(1);
  }
  return name;
}

function isCompare(opcode: Opcode): boolean {
  switch (opcode) {
    case Opcode.JUMPIF:
    case Opcode.JUMPIFNOT:
    case Opcode.JUMPIFEQ:
    case Opcode.JUMPIFLE:
    case Opcode.JUMPIFLT:
    case Opcode.JUMPIFNOTEQ:
    case Opcode.JUMPIFNOTLE:
    case Opcode.JUMPIFNOTLT:
    case Opcode.JUMPXEQKNIL:
    case Opcode.JUMPXEQKB:
    case Opcode.JUMPXEQKN:
    case Opcode.JUMPXEQKS:
      return true;
    default:
      return false;
  }
}

function isGenericPrep(opcode: Opcode | undefined): boolean {
  return (
    opcode === Opcode.FORGPREP ||
    opcode === Opcode.FORGPREP_INEXT ||
    opcode === Opcode.FORGPREP_NEXT
  );
}

function isControlOnly(opcode: Opcode): boolean {
  switch (opcode) {
    case Opcode.JUMP:
    case Opcode.JUMPBACK:
    case Opcode.JUMPX:
    case Opcode.FORNPREP:
    case Opcode.FORNLOOP:
    case Opcode.FORGPREP:
    case Opcode.FORGLOOP:
    case Opcode.FORGPREP_INEXT:
    case Opcode.FORGPREP_NEXT:
      return true;
    default:
      return false;
  }
}

/** Source reconstruction emits the fallback CALL once for either runtime
 * path. Count its callee/arguments, not FASTCALL's duplicate VM-only operands.
 * Generic FASTCALL has no explicit argument uses at all; ignoring the fallback
 * makes real arguments appear dead and can evaluate their expressions twice.
 * Iteration backedges are protocol reads; preparation instructions consume
 * the source bounds/iterators once and therefore remain real uses. */
function isFakeUse(opcode: Opcode): boolean {
  if (isFastCall(opcode)) return true;
  switch (opcode) {
    case Opcode.FORNLOOP:
    case Opcode.FORGLOOP:
    case Opcode.JUMP:
    case Opcode.JUMPBACK:
    case Opcode.JUMPX:
    case Opcode.CLOSEUPVALS:
    case Opcode.BREAK:
    case Opcode.PREPVARARGS:
    case Opcode.COVERAGE:
    case Opcode.NOP:
      return true;
    default:
      return false;
  }
}

/** Instructions that compute their destination from register operands.
 * Loop machinery and calls address fixed register windows instead. */
function isOperandInstruction(opcode: Opcode): boolean {
  switch (opcode) {
    case Opcode.MOVE:
    case Opcode.GETTABLE:
    case Opcode.GETTABLEKS:
    case Opcode.GETUDATAKS:
    case Opcode.GETTABLEN:
    case Opcode.NAMECALL:
    case Opcode.NAMECALLUDATA:
    case Opcode.ADD: case Opcode.SUB: case Opcode.MUL: case Opcode.DIV: case Opcode.MOD: case Opcode.POW: case Opcode.IDIV:
    case Opcode.ADDK: case Opcode.SUBK: case Opcode.MULK: case Opcode.DIVK: case Opcode.MODK: case Opcode.POWK: case Opcode.IDIVK:
    case Opcode.SUBRK: case Opcode.DIVRK:
    case Opcode.AND: case Opcode.OR: case Opcode.ANDK: case Opcode.ORK:
    case Opcode.NOT: case Opcode.MINUS: case Opcode.LENGTH:
      return true;
    default:
      return false;
  }
}

function isTableWrite(insn: DecodedInstruction, register: number): boolean {
  return (
    ((insn.opcode === Opcode.SETTABLEKS || insn.opcode === Opcode.SETTABLEN || insn.opcode === Opcode.SETTABLE) &&
      insn.b === register) ||
    (insn.opcode === Opcode.SETLIST && insn.a === register)
  );
}

function isLiteralOne(expression: Expression): boolean {
  return expression.kind === "literal" && expression.value === 1;
}

function isNilLiteral(expression: Expression | undefined): boolean {
  return expression?.kind === "literal" && expression.value === null;
}

function isPackish(expression: Expression): boolean {
  return expression.kind === "call" || expression.kind === "method-call" || expression.kind === "vararg";
}

function binop(opcode: Opcode): BinaryOperator {
  switch (opcode) {
    case Opcode.ADD:
    case Opcode.ADDK:
      return "+";
    case Opcode.SUB:
    case Opcode.SUBK:
    case Opcode.SUBRK:
      return "-";
    case Opcode.MUL:
    case Opcode.MULK:
      return "*";
    case Opcode.DIV:
    case Opcode.DIVK:
    case Opcode.DIVRK:
      return "/";
    case Opcode.MOD:
    case Opcode.MODK:
      return "%";
    case Opcode.POW:
    case Opcode.POWK:
      return "^";
    case Opcode.IDIV:
    case Opcode.IDIVK:
      return "//";
    case Opcode.AND:
    case Opcode.ANDK:
      return "and";
    case Opcode.OR:
    case Opcode.ORK:
      return "or";
    default:
      return "+";
  }
}

function unop(opcode: Opcode): "not" | "-" | "#" {
  if (opcode === Opcode.NOT) {
    return "not";
  }
  if (opcode === Opcode.LENGTH) {
    return "#";
  }
  return "-";
}

function compareOp(opcode: Opcode): BinaryOperator {
  switch (opcode) {
    case Opcode.JUMPIFEQ:
    case Opcode.JUMPIFNOTEQ:
      return "==";
    case Opcode.JUMPIFLT:
    case Opcode.JUMPIFNOTLT:
      return "<";
    case Opcode.JUMPIFLE:
    case Opcode.JUMPIFNOTLE:
      return "<=";
    default:
      return "==";
  }
}

// Decoding and CFG construction keep each block in increasing PC order.
// AUX words introduce gaps; use a lower bound rather than a PC offset.
function firstInstructionAtOrAfter(instructions: readonly DecodedInstruction[], pc: number): number {
  let lo = 0, hi = instructions.length;
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (instructions[mid]!.pc < pc) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function isPureValue(expression: Expression): boolean {
  switch (expression.kind) {
    case "literal":
      return true;
    case "identifier":
      return true;
    case "unary":
      return isPureValue(expression.argument);
    default:
      return false;
  }
}

/** Ordered writes stay inside the array. Adding nil positions here neither
 * rehashes the fresh table nor changes an open tail's arity. */
function fixedArrayReservation(definition: DecodedInstruction | undefined, fields: TableField[]):
    { size: number; indices: number[] } | undefined {
  const size = definition?.aux ?? 0;
  if (definition?.opcode !== Opcode.NEWTABLE || definition.b !== 0 || size > 16 || size <= fields.length) return undefined;
  const indices: number[] = [];
  for (const field of fields) {
    const index = field.key?.kind === "literal" ? field.key.value : undefined;
    if (field.name !== undefined || typeof index !== "number" || !Number.isInteger(index) || index > size ||
        index <= (indices.at(-1) ?? 0) ||
        (field.list ? singleValue(field.value) !== field.value : field.value.kind !== "literal")) return undefined;
    indices.push(index);
  }
  return { size, indices };
}

/** Record only a bounded, exact initialization. After a possible hash
 * insertion a later SETLIST may resize, not just store numeric keys. Such
 * mixed schedules, open tails and effectful operands remain on the old path. */
function fixedMixedReservation(definition: DecodedInstruction | undefined, fields: TableField[], normalized: TableField[]):
    { arraySize: number; hashLog: number; keys: (number | string)[] } | undefined {
  if (definition?.opcode !== Opcode.NEWTABLE || definition.b === 0 || definition.b > 5 || fields.length > 16) return undefined;
  const allocated = definition.aux ?? 0;
  let arraySize = allocated;
  let listEnd = 0;
  let keyed = false;
  let mayResize = false;
  const keys: (number | string)[] = [];
  for (const field of fields) {
    if (field.value.kind !== "literal" || typeof field.value.value === "bigint" ||
        (typeof field.value.value === "number" && !Number.isFinite(field.value.value))) return undefined;
    const key = field.name ?? (field.key?.kind === "literal" ? field.key.value : undefined);
    if (typeof key !== "string" && (typeof key !== "number" || !Number.isFinite(key))) return undefined;
    if (field.list) {
      if (key !== ++listEnd || mayResize || (key > allocated && keyed)) return undefined;
      arraySize = Math.max(arraySize, key);
    } else {
      keyed = true;
      if (typeof key !== "number" || !Number.isInteger(key) || key < 1 || key > arraySize) mayResize = true;
    }
    keys.push(key);
  }
  if (arraySize < 1 || arraySize > 16) return undefined;
  const positional = normalized.filter(f => !f.key && f.name === undefined).length;
  const record = normalized.length - positional;
  const hashLog = record ? 1 + Math.ceil(Math.log2(record)) : 0;
  // Use ordinary constructor syntax if it would keep both reservations.
  if (positional === arraySize && hashLog === definition.b) return undefined;
  return { arraySize, hashLog: definition.b, keys };
}

/** Recover positional slots without letting named fields truncate an open tail.
 * Keyed stores remain single-valued even when a compact array form is possible. */
function normalizeArrayFields(fields: TableField[]): TableField[] {
  let position = 1;
  const hasList = fields.some(field => field.list);
  const plainArray = !hasList && fields.every((field, index) =>
    field.key?.kind === "literal" && field.key.value === index + 1);
  return fields.map(({list, ...field}) => {
    if ((list || plainArray) && field.key?.kind === "literal" && field.key.value === position) {
      position++;
      return { value: list ? field.value : singleValue(field.value) };
    }
    return field;
  });
}

function captureDefine(statements: Statement[], _register: number): Expression | undefined {
  for (const statement of statements) {
    if (statement.kind === "local" && statement.values.length === 1 && statement.names.length === 1) {
      return statement.values[0];
    }
    if (statement.kind === "assign" && statement.values.length === 1 && statement.targets.length === 1) {
      return statement.values[0];
    }
  }
  return undefined;
}

/** A prepared guard may pin a table receiver before evaluating its key.
 * Fold only one unnamed native scratch, and only when the first evaluated
 * leaf is the scratch itself: no prior operand can observe the move. */
export function foldSingleGuardScratch(setup: readonly Statement[], test: Expression): Expression | undefined {
  const statement=setup[0];
  if (setup.length!==1 || statement?.kind!=="local" || statement.names.length!==1 ||
      statement.values.length!==1 || !statement.definition || statement.definition.debugName!==undefined ||
      statement.debugDeclaration || statement.slotDefinitions || statement.preserveEvaluationOrder ||
      statement.syntheticLoopTail) return;
  const name=statement.names[0]!;
  let first=test;
  for(let steps=0;steps<12;steps++){
    if(first.kind==="unary")first=first.argument;
    else if(first.kind==="paren")first=first.expression;
    else if(first.kind==="index")first=first.table;
    else if(first.kind==="property")first=first.object;
    else if(first.kind==="binary"&&!first.nativeReadOrder)first=first.left;
    else break;
  }
  if(first.kind!=="identifier" || first.name!==name || "unresolvedRegisterOwner" in first)return;
  // The regular single-use folder still rejects intervening evaluation,
  // multiple reads, shadowing and any change to the scalar use.
  const guard:Statement={kind:"if",test,consequent:block([]),branches:[]};
  const folded=foldTemporaries({kind:"chunk",body:block([statement,guard])});
  const result=folded.body.statements[0];
  return folded.body.statements.length===1 && result?.kind==="if" ? result.test : undefined;
}

function makeIfExpr(test: Expression, consequent: Expression, alternate: Expression): Expression {
  if (alternate.kind === "if-expr") {
    return {
      kind: "if-expr",
      test,
      consequent,
      branches: [{ test: alternate.test, value: alternate.consequent }, ...alternate.branches],
      alternate: alternate.alternate,
    };
  }
  return { kind: "if-expr", test, consequent, branches: [], alternate };
}

function guardedValue(
  guard: Expression, guards: Expression[], value: Expression, fallback: Expression, selectsTruthyResult = false,
): Expression {
  const test = foldAnd([guard, ...guards]);
  // When JUMPIF carries its operand to the join, Luau's `or` returns that
  // exact operand. Repeating it in an if-expression would run a call twice.
  return selectsTruthyResult ? { kind: "binary", op: "or", left: test, right: fallback }
    : makeIfExpr(test, value, fallback);
}

function foldAnd(expressions: Expression[]): Expression {
  let result = expressions[0]!;
  for (let i = 1; i < expressions.length; i++) {
    result = { kind: "binary", op: "and", left: result, right: expressions[i]! };
  }
  return result;
}

function sameExpr(left: Expression | undefined, right: Expression | undefined): boolean {
  if (!left || !right) {
    return false;
  }
  return expressionsEqual(left, right);
}

function fieldAccessOf(object: Expression, field: TableField): Expression {
  if (field.name) {
    return { kind: "property", object, name: field.name };
  }
  if (field.key) {
    return { kind: "index", table: object, key: field.key };
  }
  return object;
}

/** `if a then <if b then X end> end` → `if a and b then X end`. */
function fuseGuardChain(statement: Statement): Statement {
  if (statement.kind !== "if" || statement.alternate || statement.branches.length > 0) {
    return statement;
  }
  const inner = statement.consequent.statements[0];
  if (
    statement.consequent.statements.length !== 1 ||
    !inner ||
    inner.kind !== "if" ||
    inner.branches.length > 0 ||
    inner.alternate
  ) {
    return statement;
  }
  return {
    kind: "if",
    test: { kind: "binary", op: "and", left: statement.test, right: inner.test },
    consequent: inner.consequent,
    branches: [],
  };
}

function firstParamIsReceiver(fn: { params: string[]; body: Block; firstParameterDebugName?: string }): boolean {
  const first = fn.params[0];
  if (!first) {
    return false;
  }
  // A named argument (e.g. rgb.R) is not an implicit receiver merely
  // because its value has fields. When entry metadata exists, preserve it.
  if (fn.firstParameterDebugName !== undefined && fn.firstParameterDebugName !== "self") {
    return false;
  }
  let receiver = false;
  const visit = (expression: Expression): void => {
    if (receiver) {
      return;
    }
    switch (expression.kind) {
      case "property":
        if (expression.object.kind === "identifier" && expression.object.name === first) {
          receiver = true;
        }
        visit(expression.object);
        break;
      case "index":
        if (expression.table.kind === "identifier" && expression.table.name === first) {
          receiver = true;
        }
        visit(expression.table);
        visit(expression.key);
        break;
      case "method-call":
        if (expression.object.kind === "identifier" && expression.object.name === first) {
          receiver = true;
        }
        visit(expression.object);
        expression.args.forEach(visit);
        break;
      case "call":
        visit(expression.callee);
        expression.args.forEach(visit);
        break;
      case "binary":
        visit(expression.left);
        visit(expression.right);
        break;
      case "unary":
        visit(expression.argument);
        break;
      case "table":
        expression.fields.forEach((field) => {
          if (field.key) {
            visit(field.key);
          }
          visit(field.value);
        });
        break;
      case "function-expr":
        break;
      case "if-expr":
        visit(expression.test);
        visit(expression.consequent);
        expression.branches.forEach((branch) => {
          visit(branch.test);
          visit(branch.value);
        });
        visit(expression.alternate);
        break;
      case "interp":
        expression.parts.forEach((part) => {
          if (part.kind === "expr" && typeof part.value !== "string") {
            visit(part.value);
          }
        });
        break;
      case "paren":
        visit(expression.expression);
        break;
      default:
        break;
    }
  };
  const visitStmt = (statement: Statement): void => {
    if (receiver) {
      return;
    }
    switch (statement.kind) {
      case "local":
        statement.values.forEach(visit);
        break;
      case "assign":
        statement.targets.forEach(visit);
        statement.values.forEach(visit);
        break;
      case "expression-stmt":
        visit(statement.expression);
        break;
      case "return":
        statement.values.forEach(visit);
        break;
      case "if":
        visit(statement.test);
        statement.consequent.statements.forEach(visitStmt);
        statement.branches.forEach((branch) => {
          visit(branch.test);
          branch.body.statements.forEach(visitStmt);
        });
        statement.alternate?.statements.forEach(visitStmt);
        break;
      case "while":
        visit(statement.test);
        statement.body.statements.forEach(visitStmt);
        break;
      case "repeat":
        statement.body.statements.forEach(visitStmt);
        visit(statement.test);
        break;
      case "numeric-for":
        visit(statement.start);
        visit(statement.stop);
        if (statement.step) {
          visit(statement.step);
        }
        statement.body.statements.forEach(visitStmt);
        break;
      case "generic-for":
        statement.iterators.forEach(visit);
        statement.body.statements.forEach(visitStmt);
        break;
      case "do":
        statement.body.statements.forEach(visitStmt);
        break;
      case "function-decl":
        statement.body.statements.forEach(visitStmt);
        break;
      default:
        break;
    }
  };
  fn.body.statements.forEach(visitStmt);
  return receiver && canIntroduceImplicitSelf(fn);
}

function renameIdentifiers(body: Block, rename: Map<string, string>): Block {
  return renameFreeBindings(body, rename);
}


function objectText(expression: Expression): string | undefined {
  if (expression.kind === "identifier") {
    return expression.name;
  }
  if (expression.kind === "property") {
    const object = objectText(expression.object);
    return object ? `${object}.${expression.name}` : undefined;
  }
  return undefined;
}

export function materializeLocals(statements: Statement[]): Statement[] {
  return statements;
}

export type { LuauConstant };

// A single bytecode block can emit more statements than JavaScript allows
// in a function's argument list. Append directly and keep their order.
function appendStatements(target: Statement[], batch: readonly Statement[]): void {
  for (let i = 0; i < batch.length; i++) target.push(batch[i]!);
}

/** All paths have already left the current structured region. */
function endsControl(statements: Statement[]): boolean {
  const last = statements.at(-1);
  if (!last) return false;
  if (last.kind === "break" || last.kind === "continue" || last.kind === "return") return true;
  if (last.kind === "if") return Boolean(last.alternate) && endsControl(last.consequent.statements) &&
    last.branches.every(branch => endsControl(branch.body.statements)) && endsControl(last.alternate!.statements);
  return false;
}
