import type { CallExpression } from "../ast/Ast.js";
import type { BasicBlock } from "../cfg/ControlFlowGraph.js";
import type { DecodedInstruction } from "../decode/DecodedInstruction.js";
import { normalizationSource } from "../decode/NormalizeControlFlow.js";
import { Opcode } from "../decode/Opcode.js";
import type { BytecodeModule, Prototype } from "../decode/Prototype.js";

type IteratorFactory = "pairs" | "ipairs";
const isFactory = (name: string | undefined): name is IteratorFactory => name === "pairs" || name === "ipairs";
const origin = (instruction: DecodedInstruction): number => instruction.originalPc ?? instruction.pc;

export function tableIteratorImport(
  prototype: Prototype, load: DecodedInstruction,
): { cached: IteratorFactory; dynamic: IteratorFactory } | undefined {
  if (load.opcode !== Opcode.GETIMPORT || load.aux === undefined || (load.aux >>> 30) !== 1) return;
  const cached = prototype.constants[load.d];
  const dynamic = prototype.constants[(load.aux >>> 20) & 1023];
  if (cached?.kind !== "import" || cached.path.length !== 1 || !isFactory(cached.path[0]) ||
      dynamic?.kind !== "string" || !isFactory(dynamic.value)) return;
  return {cached: cached.path[0], dynamic: dynamic.value};
}

const replacedFactories = new WeakMap<BytecodeModule, boolean>();
function mayReplaceFactories(module: BytecodeModule): boolean {
  let result = replacedFactories.get(module);
  if (result !== undefined) return result;
  result = module.prototypes.some(p => {
    const raw = normalizationSource(p);
    // A direct global write invalidates compiler recognition of the source
    // factory. _G can also expose the actual environment in some embedders.
    return raw.constants.some(c => c.kind === "string" && c.value === "_G") ||
      raw.instructions.some(i => {
        if (i.opcode !== Opcode.SETGLOBAL) return false;
        const name = raw.constants[i.aux ?? -1];
        return name?.kind === "string" && isFactory(name.value);
      });
  });
  replacedFactories.set(module, result);
  return result;
}

function indexAt(prototype: Prototype, pc: number): number {
  let low = 0, high = prototype.instructions.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (prototype.instructions[mid]!.pc < pc) low = mid + 1;
    else high = mid;
  }
  return prototype.instructions[low]?.pc === pc ? low : -1;
}

const incoming = new WeakMap<Prototype, ReadonlyMap<number, number[]>>();
function incomingTargets(raw: Prototype): ReadonlyMap<number, number[]> {
  const known = incoming.get(raw);
  if (known) return known;
  const targets = new Map<number, number[]>();
  for (const i of raw.instructions) {
    if (i.jumpTarget === undefined) continue;
    const from = targets.get(i.jumpTarget);
    if (from) from.push(i.pc);
    else targets.set(i.jumpTarget, [i.pc]);
  }
  incoming.set(raw, targets);
  return targets;
}

function localTableBirth(raw: Prototype, before: number, register: number): number | undefined {
  for (let index = before - 1; index >= 0 && before - index <= 64; index--) {
    const i = raw.instructions[index]!;
    if (i.defs.includes(register)) {
      if (i.opcode === Opcode.NEWTABLE || i.opcode === Opcode.DUPTABLE) return i.pc;
      return;
    }
    // Only private constructor writes and inert register setup can sit
    // between allocation and the packet. In particular no open packs, calls,
    // REF writes, control-flow changes or metamethod dispatch.
    switch (i.opcode) {
      case Opcode.NOP:
      case Opcode.MOVE:
      case Opcode.LOADNIL:
      case Opcode.LOADN:
      case Opcode.LOADK:
      case Opcode.LOADKX:
        break;
      case Opcode.LOADB:
        if (i.c !== 0) return;
        break;
      case Opcode.SETLIST:
        if (i.a !== register || i.c === 0) return;
        break;
      case Opcode.SETTABLEKS:
      case Opcode.SETTABLEN:
        if (i.b !== register) return;
        break;
      default:
        return;
    }
  }
}

/** An inconsistent import and loop packet can have *one* source lowering
 * even though neither hint is authoritative alone. In the VM's safe builtin
 * environment the cached factory selects the prep guard; the latch's AUX
 * selects traversal. In an unsafe environment the AUX import selects the
 * actual generator and the specialized prep never replaces it. Only use the
 * latter factory when it expresses both cases. (Ordinary optimized Luau
 * recompilation uses the equivalent specialized prep on the unsafe path.)
 */
export function coincidentTableIteratorFactory(
  module: BytecodeModule, prototype: Prototype, home: BasicBlock,
  prep: DecodedInstruction, step: DecodedInstruction, call: CallExpression,
): IteratorFactory | undefined {
  const inext = prep.opcode === Opcode.FORGPREP_INEXT;
  if ((!inext && prep.opcode !== Opcode.FORGPREP_NEXT) || step.opcode !== Opcode.FORGLOOP ||
      step.a !== prep.a || prep.jumpTarget !== step.pc || step.aux === undefined || (step.aux >>> 31) === Number(inext) ||
      ((step.aux & 0x7fffffff) !== 1 && (step.aux & 0x7fffffff) !== 2) ||
      call.open || call.preserveBoundary || call.callee.kind !== "identifier" ||
      call.args.length !== 1 || call.args[0]?.kind !== "identifier" || call.evaluation?.ownerProtoId !== prototype.id) return;
  const [load, move, invoke, blockPrep] = home.instructions.slice(-4);
  const base = prep.a;
  if (blockPrep !== prep || load?.opcode !== Opcode.GETIMPORT || load.a !== base ||
      move?.opcode !== Opcode.MOVE || move.a !== base + 1 || move.b >= base ||
      (invoke?.opcode !== Opcode.CALL && invoke?.opcode !== Opcode.CALLFB) ||
      invoke.a !== base || invoke.b !== 2 || invoke.c !== 4 || invoke.pc !== call.evaluation.pc) return;
  const raw = normalizationSource(prototype);
  const at = indexAt(raw, origin(prep)), latch = raw.instructions[indexAt(raw, origin(step))];
  if (at < 3 || !latch || latch.opcode !== step.opcode || latch.a !== base || latch.aux !== step.aux) return;
  const packet = raw.instructions.slice(at - 3, at + 1);
  const encodedPrep = packet[3]!;
  if ([load, move, invoke].some((i, n) => origin(i) !== packet[n]!.pc ||
      i.rawWord !== packet[n]!.rawWord || i.aux !== packet[n]!.aux) ||
      encodedPrep.opcode !== prep.opcode || encodedPrep.a !== base ||
      encodedPrep.jumpTarget !== latch.pc || latch.jumpTarget !== encodedPrep.pc + encodedPrep.width ||
      latch.pc <= encodedPrep.pc || latch.pc - encodedPrep.pc > 1024) return;
  const factories = tableIteratorImport(raw, packet[0]!);
  if (!factories || factories.cached !== (inext ? "ipairs" : "pairs") ||
      factories.dynamic !== ((step.aux >>> 31) === 1 ? "ipairs" : "pairs") ||
      call.callee.name !== factories.cached) return;
  const birth = localTableBirth(raw, at - 3, move.b);
  if (birth === undefined || encodedPrep.pc - birth > 256 || mayReplaceFactories(module)) return;
  const targets = incomingTargets(raw);
  for (let pc = birth + 1; pc <= latch.pc; pc++) {
    if (targets.get(pc)?.some(from => pc <= encodedPrep.pc || from < encodedPrep.pc || from > latch.pc)) return;
  }
  return factories.dynamic;
}
