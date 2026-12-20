import { block, ident, lit, type BinaryOperator, type Expression, type Statement } from "../ast/Ast.js";
import type { ControlFlowGraph } from "../cfg/ControlFlowGraph.js";
import type { PostDominatorTree } from "../cfg/Dominators.js";
import type { DecodedInstruction } from "../decode/DecodedInstruction.js";
import { Opcode } from "../decode/Opcode.js";
import { isValidIdentifier, type NameAllocator } from "./Naming.js";

const binary = new Map<Opcode, BinaryOperator>([
  [Opcode.ADD, "+"], [Opcode.SUB, "-"], [Opcode.MUL, "*"], [Opcode.DIV, "/"],
  [Opcode.MOD, "%"], [Opcode.POW, "^"], [Opcode.IDIV, "//"],
]);

/** A topological, one-statement-per-block fallback for badly overlapping
 * acyclic regions. This does not introduce a loop, a call frame, a table,
 * or a closure to transport the live state: only ordinary lexical slots.
 * Each tested block can execute at most once because all edges go forward.
 *
 * Do not use it for ordinary structured regions or when operations would
 * need a fast path, an open stack pack, a captured cell or allocation hints.
 */
export function lowerOverlappingDag(
  cfg: ControlFlowGraph, post: PostDominatorTree, params: readonly string[], names: NameAllocator,
): Statement[] | undefined {
  const p = cfg.prototype;
  if (cfg.blocks.length < 32 || p.maxStackSize > 48 || p.numUpvalues || p.isVararg ||
      p.feedback.length || params.length !== p.numParams || params.length > p.maxStackSize) return;
  const blocks = cfg.blocks.filter(b => !b.unreachable);
  if (blocks.length < 32 || blocks.length > 768) return;
  const predecessors = cfg.blocks.map(b => b.predecessors.filter(id => !cfg.blocks[id]?.unreachable).length);
  const order = [cfg.entry];
  for (let at = 0; at < order.length; at++) {
    for (const next of cfg.blocks[order[at]!]!.successors) {
      if (--predecessors[next]! === 0) order.push(next);
    }
  }
  if (order.length !== blocks.length || predecessors[cfg.entry] !== 0) return;
  const rank = new Map(order.map((id, index) => [id, index]));
  if (!expandsSharedRegions(cfg, post, rank)) return;

  // Validate the complete region before reserving names or emitting anything.
  // The local slot vector models scalar registers, not the VM's dynamic top.
  const valid = (r: number): boolean => Number.isInteger(r) && r >= 0 && r < p.maxStackSize;
  for (const b of blocks) {
    const last = b.instructions.at(-1);
    if (!last || !b.successors.every(id => rank.has(id) && rank.get(id)! > rank.get(b.id)!)) return;
    if (b.successors.length === 0 ? last.opcode !== Opcode.RETURN
      : b.successors.length > 1 && (b.successors.length !== 2 || !isPredicate(last.opcode) ||
          b.branch === undefined || b.fallthrough === undefined)) return;
    for (const i of b.instructions) {
      if (!i.uses.every(valid) || !i.defs.every(valid)) return;
      const constant = p.constants[i.constantIndex ?? -1];
      if (binary.has(i.opcode) || isPredicate(i.opcode)) continue;
      switch (i.opcode) {
        case Opcode.NOP: case Opcode.MOVE: case Opcode.LOADN: case Opcode.LOADNIL: case Opcode.LOADB:
        case Opcode.LENGTH: case Opcode.MINUS: case Opcode.NOT:
        case Opcode.GETTABLE: case Opcode.GETTABLEN:
        case Opcode.JUMP: case Opcode.JUMPX: case Opcode.JUMPBACK: break;
        case Opcode.LOADK: case Opcode.LOADKX:
          if (constant?.kind !== "nil" && constant?.kind !== "boolean" && constant?.kind !== "number" &&
              constant?.kind !== "string" && constant?.kind !== "integer") return;
          break;
        case Opcode.GETGLOBAL:
          if (constant?.kind !== "string" || !isValidIdentifier(constant.value) ||
              constant.value === "getfenv" || constant.value === "setfenv" || constant.value === "debug") return;
          break;
        case Opcode.GETTABLEKS:
          if (constant?.kind !== "string") return;
          break;
        case Opcode.NEWTABLE:
          // Size and allocation order are observable for holey tables.
          if (i.b !== 0 || i.aux !== 0) return;
          break;
        case Opcode.CALL:
          if (!i.call || i.b === 0 || i.c === 0) return;
          break;
        case Opcode.RETURN:
          if (i.b === 0) return;
          break;
        default: return;
      }
    }
  }

  const slots = Array.from({ length: p.maxStackSize }, (_, reg) => params[reg] ?? names.reserve(`slot${reg}`));
  const state = names.reserve("flowState");
  const reg = (r: number): Expression => ident(slots[r]!);
  const span = (start: number, count: number): Expression[] => Array.from({length: count}, (_, i) => reg(start + i));
  const write = (r: number, value: Expression): Statement => ({kind: "assign", targets: [reg(r)], values: [value]});
  const setState = (id: number): Statement => ({kind: "assign", targets: [ident(state)], values: [lit(rank.get(id)!)]});
  const constValue = (i: DecodedInstruction): Expression => {
    const c = p.constants[i.constantIndex!]!;
    return c.kind === "nil" || !("value" in c) ? lit(null) : lit(c.value);
  };
  const emit = (i: DecodedInstruction): Statement | undefined => {
    const op = binary.get(i.opcode);
    if (op !== undefined) return write(i.a, {kind: "binary", op, left: reg(i.b), right: reg(i.c)});
    switch (i.opcode) {
      case Opcode.MOVE: return write(i.a, reg(i.b));
      case Opcode.LOADN: return write(i.a, lit(i.d));
      case Opcode.LOADNIL: return write(i.a, lit(null));
      case Opcode.LOADB: return write(i.a, lit(i.b !== 0));
      case Opcode.LOADK: case Opcode.LOADKX: return write(i.a, constValue(i));
      case Opcode.GETGLOBAL: {
        const c = p.constants[i.constantIndex!]!;
        if (c.kind === "string") return write(i.a, ident(c.value));
        return;
      }
      case Opcode.GETTABLEKS: return write(i.a, {kind: "index", table: reg(i.b), key: constValue(i)});
      case Opcode.GETTABLE: case Opcode.GETTABLEN: return write(i.a, {kind: "index", table: reg(i.b),
        key: i.opcode === Opcode.GETTABLEN ? lit(i.c + 1) : reg(i.c)});
      case Opcode.NEWTABLE: return write(i.a, {kind: "table", fields: []});
      case Opcode.LENGTH: case Opcode.MINUS: case Opcode.NOT: return write(i.a, {kind: "unary",
        op: i.opcode === Opcode.LENGTH ? "#" : i.opcode === Opcode.MINUS ? "-" : "not", argument: reg(i.b)});
      case Opcode.CALL: {
        const call: Expression = {kind: "call", callee: reg(i.a), args: span(i.a + 1, i.b - 1), open: false};
        return i.c === 1 ? {kind: "expression-stmt", expression: call}
          : {kind: "assign", targets: span(i.a, i.c - 1), values: [call]};
      }
      case Opcode.RETURN: return {kind: "return", values: span(i.a, i.b - 1)};
      default: return;
    }
  };

  const result: Statement[] = [];
  if (params.length !== slots.length) result.push({kind: "local", names: slots.slice(params.length), values: []});
  result.push({kind: "local", names: [state], values: [lit(0)]});
  for (const id of order) {
    const b = cfg.blocks[id]!;
    const body = b.instructions.flatMap(i => {
      const statement = emit(i);
      return statement === undefined ? [] : [statement];
    });
    if (b.successors.length === 2) {
      body.push({kind: "if", test: predicate(b.instructions.at(-1)!, reg),
        consequent: block([setState(b.branch!)]), branches: [], alternate: block([setState(b.fallthrough!)])});
    } else if (b.successors.length === 1) {
      // A jump to its own fallthrough still evaluates its predicate.
      const last = b.instructions.at(-1)!;
      if (isPredicate(last.opcode)) {
        body.push({kind: "local", names: [names.reserve("_")], values: [predicate(last, reg)], preserveEvaluationOrder: true});
      }
      body.push(setState(b.successors[0]!));
    }
    result.push({kind: "if",
      test: {kind: "binary", op: "==", left: ident(state), right: lit(rank.get(id)!)},
      consequent: block(body), branches: []});
  }
  return result;
}

function isPredicate(op: Opcode): boolean {
  return op === Opcode.JUMPIF || op === Opcode.JUMPIFNOT ||
    op === Opcode.JUMPIFEQ || op === Opcode.JUMPIFNOTEQ || op === Opcode.JUMPIFLT ||
    op === Opcode.JUMPIFNOTLT || op === Opcode.JUMPIFLE || op === Opcode.JUMPIFNOTLE;
}

function predicate(i: DecodedInstruction, reg: (r: number) => Expression): Expression {
  const a = reg(i.a);
  switch (i.opcode) {
    case Opcode.JUMPIF: return a;
    case Opcode.JUMPIFNOT: return {kind: "unary", op: "not", argument: a};
    default: {
      const op = i.opcode === Opcode.JUMPIFEQ || i.opcode === Opcode.JUMPIFNOTEQ ? "==" :
        i.opcode === Opcode.JUMPIFLT || i.opcode === Opcode.JUMPIFNOTLT ? "<" : "<=";
      const test: Expression = {kind: "binary", op, left: a, right: reg(i.aux!)};
      return i.opcode === Opcode.JUMPIFNOTEQ || i.opcode === Opcode.JUMPIFNOTLT || i.opcode === Opcode.JUMPIFNOTLE
        ? {kind: "unary", op: "not", argument: test} : test;
    }
  }
}

/** A small memoized model of recursive region duplication. Ordinary
 * diamonds merge at their immediate post-dominator and cost ~one visit per
 * block even if the raw path count is exponential. Only a large overlap
 * cost selects the less structured fallback. */
function expandsSharedRegions(
  cfg: ControlFlowGraph, post: PostDominatorTree, rank: ReadonlyMap<number, number>,
): boolean {
  const cap = Math.max(1024, rank.size * 16);
  const memo = new Map<number, number>();
  let pending = 0;
  const cost = (at: number | undefined, stop: number | undefined): number => {
    if (at === undefined || at === stop) return 0;
    const key = at * (cfg.blocks.length + 1) + (stop ?? cfg.blocks.length);
    const existing = memo.get(key);
    if (existing !== undefined) return existing;
    if (++pending > cap) return cap + 1;
    const b = cfg.blocks[at]!;
    const selected = post.ipdom[at];
    const selectedRank = selected === undefined ? undefined : rank.get(selected);
    const join = selectedRank !== undefined && selectedRank > rank.get(at)! &&
      (stop === undefined || selectedRank < rank.get(stop)!) ? selected : stop;
    const result = b.successors.length === 2
      ? 1 + cost(b.successors[0], join) + cost(b.successors[1], join) + cost(join, stop)
      : 1 + cost(b.successors[0], stop);
    const bounded = Math.min(result, cap + 1);
    memo.set(key, bounded);
    return bounded;
  };
  return cost(cfg.entry, undefined) > cap;
}
