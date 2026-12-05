import { analyzeBindings, type LexicalBinding } from "../analysis/Bindings.js";
import type { Block, CallExpression, Chunk, Expression, LocalDeclaration, Statement } from "./Ast.js";
import { rewriteBlocks } from "./AstWalk.js";
import { nativeBooleanPacketWitness } from "./NativeBooleanPacketWitness.js";
import { Opcode } from "../decode/Opcode.js";
import type { BytecodeModule } from "../decode/Prototype.js";

/**
 * Recover a source call from a contiguous schedule of private register
 * temporaries. Only fold when the rewritten expression executes exactly the
 * original ordered sequence of external reads, operations and invocations.
 * There is no purity assumption for globals, indexing or arithmetic.
 */
export function recoverCallEvaluationPackets(ast: Chunk, normalized?: BytecodeModule, raw?: BytecodeModule): Chunk {
  const booleanWitness = nativeBooleanPacketWitness(raw);
  const { bindings, globals } = analyzeBindings(ast.body);
  if (bindings.length > 2400) return ast;
  const owners = new Map<object, LexicalBinding | null>();
  const mark = (node: object, owner: LexicalBinding): void => {
    owners.set(node, owners.has(node) && owners.get(node) !== owner ? null : owner);
  };
  for (const binding of bindings) {
    if (binding.declaration.kind === "local" && binding.declaration.names.length === 1) mark(binding.declaration, binding);
    for (const ref of [...binding.reads, ...binding.writes]) mark(ref.node, binding);
  }

  const originalCalls = new Map<number, Map<number, number>>();
  type MethodSite = {name: string; arity: number};
  const methodCalls = new Map<number, Map<number, MethodSite>>();
  const originalCallPc = (site: NonNullable<CallExpression["evaluation"]>): number | undefined => {
    if (!normalized) return site.pc;
    let byPc = originalCalls.get(site.ownerProtoId);
    if (!byPc) {
      byPc = new Map();
      const methodPcs = new Map<number, MethodSite>();
      const p = normalized.prototypes[site.ownerProtoId];
      let previous;
      for (const insn of p?.instructions ?? []) {
        if (insn.opcode === Opcode.CALL || insn.opcode === Opcode.CALLFB) {
          byPc.set(insn.pc, insn.originalPc ?? insn.pc);
          if (previous?.opcode === Opcode.NAMECALL && previous.a === insn.a &&
              previous.pc + previous.width === insn.pc &&
              typeof insn.call?.argumentCount === "number") {
            const name = p?.constants[previous.constantIndex ?? -1];
            if (name?.kind === "string") methodPcs.set(insn.pc, {name: name.value, arity: insn.call.argumentCount - 1});
          }
        }
        previous = insn;
      }
      methodCalls.set(site.ownerProtoId, methodPcs);
      originalCalls.set(site.ownerProtoId, byPc);
    }
    return byPc.get(site.pc);
  };
  const rawPositions = new Map<number, Map<number, number>>();
  const openTailOf = (call: CallExpression, pc: number): Expression | undefined => {
    if (!call.open || !call.evaluation || !call.args.length) return;
    const owner = call.evaluation.ownerProtoId;
    const p = raw?.prototypes[owner], tail = call.args.at(-1)!;
    if (!p || (tail.kind !== "call" && tail.kind !== "method-call" && tail.kind !== "vararg")) return;
    let index = rawPositions.get(owner);
    if (!index) {
      index = new Map(p.instructions.map((insn, i) => [insn.pc, i]));
      rawPositions.set(owner, index);
    }
    const at = index.get(pc);
    if (at === undefined || at === 0) return;
    const invoke = p.instructions[at]!, producer = p.instructions[at - 1]!;
    if ((invoke.opcode !== Opcode.CALL && invoke.opcode !== Opcode.CALLFB) || invoke.b !== 0 ||
        producer.pc + producer.width !== invoke.pc || producer.a !== invoke.a + call.args.length) return;
    if (tail.kind === "vararg") return producer.opcode === Opcode.GETVARARGS && producer.b === 0 ? tail : undefined;
    if ((producer.opcode !== Opcode.CALL && producer.opcode !== Opcode.CALLFB) || producer.c !== 0 ||
        !tail.evaluation || tail.evaluation.ownerProtoId !== owner || originalCallPc(tail.evaluation) !== producer.pc)
      return;
    return tail;
  };
  const body = rewriteBlocks(ast.body, (block) => {
    const output: Statement[] = [];
    const indices = new Map(block.statements.map((s, i) => [s, i] as const));
    const renew = new Map<Statement, LocalDeclaration>();
    for (const statement of block.statements) {
      const replacement = renew.get(statement);
      if (replacement) { output.push(replacement); continue; }
      if (statement.kind !== "expression-stmt" || statement.expression.kind !== "call" ||
          statement.expression.inlineForIdentity ||
          statement.expression.callee.kind !== "identifier" || !statement.expression.evaluation) {
        output.push(statement);
        continue;
      }
      const call = statement.expression, callee = owners.get(call.callee);
      const source = callee?.declaration;
      // Local definitions use original PCs while call evaluation metadata
      // refers to normalized instructions. Compare in the same domain.
      const rawPc = originalCallPc(call.evaluation!);
      const nativeStack = normalized?.prototypes[call.evaluation!.ownerProtoId]?.maxStackSize;
      if (rawPc === undefined) { output.push(statement); continue; }
      const openTail = openTailOf(call, rawPc);
      if (call.open && !openTail) { output.push(statement); continue; }
      let start = -1;
      for (let j = output.length - 1; j >= Math.max(0, output.length - 12); j--) {
        if (output[j] === source) { start = j; break; }
      }
      let recovered = start >= 0 && output.length - start >= 2
        ? fold(output.slice(start), statement, call, owners, globals, rawPc, nativeStack, methodCalls.get(call.evaluation!.ownerProtoId), booleanWitness, openTail, block, indices)
        : undefined;
      // The callee may have been saved before other statements that must
      // remain. Fold only a private suffix, never crossing those statements.
      // A known unmodified local read is inert in this suffix; external
      // captured/global reads still require exact relative ordering.
      if (!recovered && callee && !callee.captured) {
        for (let j = Math.max(0, output.length - 12); j <= output.length - 2; j++) {
          if (j === start || output[j] === source) continue;
          const result = fold(output.slice(j), statement, call, owners, globals, rawPc, nativeStack, methodCalls.get(call.evaluation!.ownerProtoId), booleanWitness, openTail, block, indices, callee);
          if (result) { start = j; recovered = result; break; }
        }
      }
      if (recovered) {
        for (const [at, decl] of recovered.renewals) renew.set(at, decl);
        output.splice(start, output.length - start, { ...statement, expression: recovered.expression });
      } else output.push(statement);
    }
    return output.length === block.statements.length ? block : { ...block, statements: output };
  });
  return body === ast.body ? ast : { ...ast, body };
}

function fold(
  sequence: Statement[],
  consumer: Statement,
  call: CallExpression,
  owners: ReadonlyMap<object, LexicalBinding | null>,
  globals: ReadonlySet<string>,
  rawCallPc: number,
  nativeStack: number | undefined,
  nativeMethodCalls: ReadonlyMap<number, {name: string; arity: number}> | undefined,
  booleanWitness: ReturnType<typeof nativeBooleanPacketWitness>,
  openTail: Expression | undefined,
  block: Block,
  indices: ReadonlyMap<Statement, number>,
  retainedCallee?: LexicalBinding,
): {expression: Expression; renewals: ReadonlyMap<Statement, LocalDeclaration>} | undefined {
  const region = new Set([...sequence, consumer]);
  const locals = new Set<LexicalBinding>(), renewals = new Map<Statement, LocalDeclaration>();
  function mayRemove(owner: LexicalBinding): boolean {
    const reads = owner.reads.filter(ref => !region.has(ref.statement));
    const writes = owner.writes.filter(ref => !region.has(ref.statement));
    if (![...owner.reads, ...owner.writes].every(ref => !ref.declarationRoot)) return false;
    if (!reads.length && !writes.length) return true;
    // Removing the packet's declaration also removes storage for later
    // writes. Only split a noncaptured, synthetic scratch local at a single
    // unconditional dominating reset in this very lexical block.
    const consumerIndex = indices.get(consumer);
    if (consumerIndex === undefined || indices.size !== block.statements.length || owner.scope !== block ||
        [...reads, ...writes].some(r => r.scope !== block || (indices.get(r.statement) ?? -1) <= consumerIndex)) return false;
    let first: Statement | undefined, firstIndex = Infinity;
    for (const write of writes) {
      const at = indices.get(write.statement)!;
      if (at < firstIndex) { first = write.statement; firstIndex = at; }
    }
    if (first?.kind !== "assign" || first.targets.length !== 1 || first.values.length !== 1 ||
        owners.get(first.targets[0]!) !== owner || reads.some(ref => indices.get(ref.statement)! <= firstIndex) ||
        renewals.has(first)) return false;
    renewals.set(first, {kind: "local", names: [owner.name], values: first.values});
    return true;
  }
  let materializedBoolean = false;
  const source = (decl: LocalDeclaration, owner: LexicalBinding): boolean =>
    decl.names.length === 1 && decl.names[0] !== "_" && decl.values.length === 1 &&
    !decl.debugDeclaration && !decl.definition?.debugName && !decl.slotDefinitions &&
    !decl.syntheticLoopTail && !decl.syntheticValueSnapshot && !decl.preserveEvaluationOrder &&
    !decl.types?.some(Boolean) && (decl.definition
      ? decl.definition.prototypeId === call.evaluation?.ownerProtoId && decl.definition.pc < rawCallPc
      : owner.reads.length === 1 && !owner.writes.length && call.args.some((arg, index) => {
        if (arg !== owner.reads[0]!.node || !booleanWitness(call, rawCallPc, index, decl)) return false;
        materializedBoolean = true;
        return true;
      }));
  for (const statement of sequence) {
    if (statement.kind === "local") {
      const owner = owners.get(statement);
      if (!owner || !source(statement, owner) || owner.captured || globals.has(owner.name) || locals.has(owner) ||
          !mayRemove(owner)) return;
      locals.add(owner);
    } else if (statement.kind !== "assign" || statement.targets.length !== 1 || statement.values.length !== 1 ||
        !locals.has(owners.get(statement.targets[0]!)!)) return;
  }

  if (retainedCallee && locals.has(retainedCallee)) return;
  if (openTail) {
    // The native open pack is indivisible. Keep its node unmodified and
    // reject any dependence on the temporaries that the packet removes.
    const todo: unknown[] = [openTail];
    let remaining = 160;
    while (todo.length) {
      if (--remaining < 0) return;
      const node = todo.pop();
      if (!node || typeof node !== "object") continue;
      if ((node as Expression).kind === "identifier") {
        const owner = owners.get(node);
        if (owner === null || owner && locals.has(owner)) return;
      }
      todo.push(...Object.values(node));
    }
  }
  // Resolve reaching definitions of this small ordered statement packet. A
  // version may have one use only. Uses cannot cross a closure or control edge.
  const previous = new Map<LexicalBinding, { value: Expression; consumed: boolean }>();
  let nextEffect = 0;
  let invalid = false;
  let sawConcat = false;
  let sawMethodCall = false;
  let sawReversedOrderComparison = false;
  let packetNodes = 0;
  // Track event slices separately for every version, so expansion places
  // effects where the nested source expression would actually evaluate them.
  const traces = new WeakMap<Expression, number[]>();
  const compile = (expression: Expression): Expression | undefined => {
    const events: number[] = [];
    let budget = 220;
    const go = (node: Expression, tail = false, depth = 0, concatOperand = false): Expression => {
      packetNodes++;
      if (--budget < 0 || depth > 22) { invalid = true; return node; }
      const sub = (child: Expression, ends = false, concat = false) => go(child, ends, depth + 1, concat);
      switch (node.kind) {
        case "literal": return node;
        case "identifier": {
          const owner = owners.get(node);
          if (owner === null) invalid = true;
          if (!owner || !locals.has(owner)) {
            if (!retainedCallee || !owner || owner.captured) events.push(nextEffect++);
            return node;
          }
          const reaching = previous.get(owner);
          if (!reaching || reaching.consumed) { invalid = true; return node; }
          reaching.consumed = true;
          const inner = traces.get(reaching.value);
          if (!inner) { invalid = true; return node; }
          events.push(...inner);
          const value = reaching.value;
          // A staged CONCAT is already one computation. Luau can compile
          // an ungrouped right-hand chain as one range operation, evaluating
          // every operand before running its first __concat metamethod.
          const grouped = tail && (value.kind === "call" || value.kind === "method-call") ||
            concatOperand && value.kind === "binary" && value.op === "..";
          return grouped ? { kind: "paren", expression: value } : value;
        }
        case "paren": {
          const expression = sub(node.expression);
          return expression === node.expression ? node : { ...node, expression };
        }
        case "unary": {
          const argument = sub(node.argument);
          events.push(nextEffect++);
          return argument === node.argument ? node : { ...node, argument };
        }
        case "index": {
          const table = sub(node.table), key = sub(node.key);
          events.push(nextEffect++);
          return table === node.table && key === node.key ? node : { ...node, table, key };
        }
        case "property": {
          const object = sub(node.object);
          events.push(nextEffect++);
          return object === node.object ? node : { ...node, object };
        }
        case "binary": {
          if (node.op === "and" || node.op === "or") { invalid = true; return node; }
          const concat = node.op === "..";
          sawConcat ||= concat;
          const first = events.length;
          const left = sub(node.left, false, concat);
          const middle = events.length;
          const right = sub(node.right, false, concat);
          const last = events.length;
          const op = node.op === "<" ? ">" : node.op === ">" ? "<" :
            node.op === "<=" ? ">=" : node.op === ">=" ? "<=" : undefined;
          // a > b dispatches exactly like b < a, including __lt
          // argument order, but evaluates the expressions in the opposite
          // order. Recover it only when an earlier staged right operand was
          // already evaluated before every effect of the left operand.
          if (op && middle > first && last > middle &&
              Math.max(...events.slice(middle, last)) < Math.min(...events.slice(first, middle))) {
            events.splice(first, last - first, ...events.slice(middle, last), ...events.slice(first, middle));
            events.push(nextEffect++);
            sawReversedOrderComparison = true;
            return { ...node, op, left: right, right: left, nativeReadOrder: undefined };
          }
          events.push(nextEffect++);
          return left === node.left && right === node.right ? node : { ...node, left, right };
        }
        case "method-call": {
          // Luau evaluates method arguments before NAMECALL performs its
          // lookup. The receiver must be an inert read of a stable local
          // or another proven NAMECALL evaluated before these arguments.
          const receiver = node.object.kind === "identifier" ? owners.get(node.object) : undefined;
          const nested = node.object.kind === "method-call";
          const stable = node.object.kind === "literal" ||
            receiver && !receiver.captured && !receiver.writes.length && !locals.has(receiver);
          const site = node.evaluation, native = site && nativeMethodCalls?.get(site.pc);
          if (node.open || !stable && !nested ||
              !site || site.ownerProtoId !== call.evaluation?.ownerProtoId || native?.name !== node.name ||
              native.arity !== node.args.length) {
            invalid = true;
            return node;
          }
          sawMethodCall = true;
          const object = nested ? sub(node.object) : node.object;
          const args = node.args.map((arg, i) => sub(arg, i === node.args.length - 1));
          events.push(nextEffect++);
          return object === node.object && args.every((arg, i) => arg === node.args[i])
            ? node : { ...node, object, args };
        }
        case "call": {
          if (node.open && (node !== call || !openTail) || node.inlineForIdentity) { invalid = true; return node; }
          const callee = sub(node.callee);
          const args = node.args.map((arg, i) => {
            const last = i === node.args.length - 1;
            if (node === call && last && arg === openTail) {
              events.push(nextEffect++);
              return arg;
            }
            return sub(arg, last);
          });
          events.push(nextEffect++);
          // The source was an ordinary call through a temporary, not a
          // syntactically available builtin or local function literal.
          if (callee === node.callee && args.every((arg, i) => arg === node.args[i])) return node;
          return { ...node, callee, args, preserveBoundary: node.preserveBoundary || callee !== node.callee };
        }
        default: invalid = true; return node;
      }
    };
    const rewritten = go(expression);
    // A distinct wrapper object is used even for aliased literals/names, so
    // two versions never overwrite one another's effect certificate.
    const result = { ...rewritten };
    traces.set(result, events);
    return invalid ? undefined : result;
  };

  for (const statement of sequence) {
    if (statement.kind !== "local" && statement.kind !== "assign") return;
    const owner = owners.get(statement.kind === "local" ? statement : statement.targets[0]!);
    if (!owner) return;
    const value = compile(statement.values[0]!);
    if (!value || previous.get(owner)?.consumed === false) return;
    previous.set(owner, { value, consumed: false });
  }
  const result = compile(call);
  if (!result || [...previous.values()].some(def => !def.consumed)) return;
  // Joined operands can stay live simultaneously near a CONCAT or NAMECALL,
  // unlike the original short-lived temporaries. Keep register headroom.
  if ((sawConcat || sawMethodCall || openTail || sawReversedOrderComparison || materializedBoolean || renewals.size !== 0) && (packetNodes > 72 || (nativeStack ?? 0) + 2 * packetNodes > 230)) return;
  const final = traces.get(result)!;
  return final.length === nextEffect && final.every((event, i) => event === i)
    ? {expression: result, renewals} : undefined;
}
