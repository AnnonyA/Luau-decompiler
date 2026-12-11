import type { Block, Chunk, Expression, Statement } from "../ast/Ast.js";
import { NameAllocator, isValidIdentifier } from "./Naming.js";
import { analyzeBindings, summarizeBindings, replaceReferences, type LexicalBinding } from "../analysis/Bindings.js";
import {
  INSTANCE_METHODS, STRING_METHODS, argumentSlot, emptyUseSummary, lowerCamel, nameFromFieldKey,
  nameFromInitializer, nameFromUses, plural, singular, type UseSummary,
} from "./NameEvidence.js";

const GENERATED = /^(?:value|result|config|index|key|item|entry|state|data|count|tmp|player|function_?|callback)(\d*)$/;
const MAKE_STEM = /^(?:make|create|build|get)([A-Z][A-Za-z0-9]*)$/;

/** Bindings the source declared (debug info or register evidence): scratch
 * folding keeps them. Set for the duration of one synchronous inference. */
let declaredNames: ReadonlySet<string> = new Set();
/** Names written by the author (debug info): never replaced by an inference. */
let debugNames: ReadonlySet<string> = new Set();
/** Allocator-suffixed name -> the name it was asked for. The suffix only kept
 * the module-wide working name unique; each function numbers its own. */
let nameStems: ReadonlyMap<string, string> = new Map();
/** Names the reconstructor chose itself. A name from anywhere else (a caller's
 * tree, debug info) is the author's and is only ever given a hint it lacks. */
let workingNames: ReadonlySet<string> = new Set();

export interface NameInferenceOptions {
  foldSingleUseTemps?: boolean;
  sourceNames?: ReadonlySet<string>;
  debugNames?: ReadonlySet<string>;
  nameStems?: ReadonlyMap<string, string>;
  workingNames?: ReadonlySet<string>;
}

export function inferHumanNames(ast: Chunk, options: NameInferenceOptions = {}): Chunk {
  declaredNames = options.sourceNames ?? new Set();
  debugNames = options.debugNames ?? new Set();
  nameStems = options.nameStems ?? new Map();
  workingNames = options.workingNames ?? new Set();
  const fold = options.foldSingleUseTemps !== false;
  const folded = { kind: "chunk" as const, body: fold ? foldScratchRegisters(ast.body) : ast.body };
  const coalesced = { kind: "chunk" as const, body: coalesceAccumulators(folded.body) };
  const inlined = { kind: "chunk" as const, body: fold ? inlineOwnedTables(coalesced.body) : coalesced.body };
  // Tables that blocked a drop may have been inlined; sweep again.
  const swept = { kind: "chunk" as const, body: fold ? foldScratchRegisters(inlined.body) : inlined.body };
  return renameChunk(swept);
}

export function repairUndeclaredAutoLocals(ast: Chunk, allocatedNames?: ReadonlySet<string>): Chunk {
  // Module globals are reserved outside the reconstruction allocator. Their
  // spelling alone (index, value, count, ...) cannot justify a local binding.
  // Keep the legacy AST-only repair when no provenance inventory is supplied.
  const globals = allocatedNames === undefined ? new Set<string>()
    : new Set([...summarizeBindings(ast.body).globals].filter(name => !allocatedNames.has(name)));
  return { kind: "chunk", body: repairBlock(ast.body, [globals]) };
}

export function isGeneratedName(name: string): boolean {
  return GENERATED.test(name);
}

function repairBlock(body: Block, scopes: Array<Set<string>>): Block {
  return { kind: "block", statements: body.statements.map((statement) => repairStatement(statement, scopes)) };
}

function declared(name: string, scopes: Array<Set<string>>): boolean {
  return scopes.some((scope) => scope.has(name));
}

function declareName(name: string, scopes: Array<Set<string>>): void {
  scopes[scopes.length - 1]?.add(name);
}

function repairStatement(statement: Statement, scopes: Array<Set<string>>): Statement {
  const expression = (value: Expression): Expression => mapFnBodies(value,
    (body, params) => repairBlock(body, [...scopes, new Set(params)]));
  switch (statement.kind) {
    case "local": {
      // Initializers see the preceding scope, not the locals being declared.
      const values = statement.values.map(expression);
      statement.names.forEach((name) => declareName(name, scopes));
      return { ...statement, values };
    }
    case "assign": {
      statement = { ...statement, targets: statement.targets.map(expression), values: statement.values.map(expression) };
      if (
        statement.targets.length === 1 &&
        statement.values.length === 1 &&
        statement.targets[0]?.kind === "identifier"
      ) {
        const name = statement.targets[0].name;
        if (isGeneratedName(name) && !declared(name, scopes)) {
          declareName(name, scopes);
          return { kind: "local", names: [name], values: statement.values };
        }
      }
      for (const target of statement.targets) {
        if (target.kind === "identifier") {
          declareName(target.name, scopes);
        }
      }
      return statement;
    }
    case "function-decl": {
      if (statement.local) {
        declareName(statement.name, scopes);
      }
      return { ...statement, body: repairBlock(statement.body, [...scopes, new Set(statement.params)]) };
    }
    case "if":
      return {
        ...statement,
        test: expression(statement.test),
        consequent: repairBlock(statement.consequent, [...scopes, new Set()]),
        branches: statement.branches.map((branch) => ({ ...branch, test: expression(branch.test), body: repairBlock(branch.body, [...scopes, new Set()]) })),
        alternate: statement.alternate ? repairBlock(statement.alternate, [...scopes, new Set()]) : undefined,
      };
    case "while":
      return { ...statement, test: expression(statement.test), body: repairBlock(statement.body, [...scopes, new Set()]) };
    case "repeat": {
      const inner = [...scopes, new Set<string>()];
      const body = repairBlock(statement.body, inner);
      const test = mapFnBodies(statement.test, (body, params) => repairBlock(body, [...inner, new Set(params)]));
      return { ...statement, body, test };
    }
    case "do":
      return { ...statement, body: repairBlock(statement.body, [...scopes, new Set()]) };
    case "numeric-for":
      return { ...statement, start: expression(statement.start), stop: expression(statement.stop),
        step: statement.step ? expression(statement.step) : undefined,
        body: repairBlock(statement.body, [...scopes, new Set([statement.name])]) };
    case "generic-for":
      return { ...statement, iterators: statement.iterators.map(expression),
        body: repairBlock(statement.body, [...scopes, new Set(statement.names)]) };
    case "return":
      return { ...statement, values: statement.values.map(expression) };
    case "expression-stmt":
      return { ...statement, expression: expression(statement.expression) };
    case "compound-assign":
      return { ...statement, target: expression(statement.target), value: expression(statement.value) };
    default:
      return statement;
  }
}

/** `x = f; x = x(a)` → `x = f(a)`. Then drop generated assigns overwritten before any read. */
function foldScratchRegisters(body: Block): Block {
  return { kind: "block", statements: foldScratchStatements(body.statements.map(mapNestedScratch)) };
}

/** Recurse through every expression slot that can contain a nested closure.
 * Earlier passes only looked in local/assign values and direct call/table
 * arguments, skipping returned functions and closures in conditionals. */
function mapFnBodies(expression: Expression, rec: (body: Block, params?: string[]) => Block): Expression {
  const walk = (value: Expression): Expression => mapFnBodies(value, rec);
  switch (expression.kind) {
    case "function-expr":
      return { ...expression, body: rec(expression.body, expression.params) };
    case "unary":
      return { ...expression, argument: walk(expression.argument) };
    case "binary":
      return { ...expression, left: walk(expression.left), right: walk(expression.right) };
    case "call":
      return { ...expression, callee: walk(expression.callee), args: expression.args.map(walk) };
    case "method-call":
      return { ...expression, object: walk(expression.object), args: expression.args.map(walk) };
    case "index":
      return { ...expression, table: walk(expression.table), key: walk(expression.key) };
    case "property":
      return { ...expression, object: walk(expression.object) };
    case "table":
      return {
        ...expression,
        fields: expression.fields.map((field) => ({
          ...field,
          key: field.key ? walk(field.key) : undefined,
          value: walk(field.value),
        })),
      };
    case "paren":
      return { ...expression, expression: walk(expression.expression) };
    case "if-expr":
      return {
        ...expression,
        test: walk(expression.test),
        consequent: walk(expression.consequent),
        branches: expression.branches.map((branch) => ({
          test: walk(branch.test),
          value: walk(branch.value),
        })),
        alternate: walk(expression.alternate),
      };
    case "interp":
      return {
        ...expression,
        parts: expression.parts.map((part) =>
          part.kind === "expr" && typeof part.value !== "string"
            ? { ...part, value: walk(part.value) }
            : part,
        ),
      };
    default:
      return expression;
  }
}

function mapNestedFunctionBlocks(statement: Statement, rec: (body: Block) => Block): Statement {
  const walk = (value: Expression): Expression => mapFnBodies(value, rec);
  switch (statement.kind) {
    case "function-decl":
      return { ...statement, body: rec(statement.body) };
    case "local":
      return { ...statement, values: statement.values.map(walk) };
    case "assign":
      return { ...statement, targets: statement.targets.map(walk), values: statement.values.map(walk) };
    case "compound-assign":
      return { ...statement, target: walk(statement.target), value: walk(statement.value) };
    case "return":
      return { ...statement, values: statement.values.map(walk) };
    case "expression-stmt":
      return { ...statement, expression: walk(statement.expression) };
    case "if":
      return {
        ...statement,
        test: walk(statement.test),
        consequent: rec(statement.consequent),
        branches: statement.branches.map((branch) => ({
          ...branch,
          test: walk(branch.test),
          body: rec(branch.body),
        })),
        alternate: statement.alternate ? rec(statement.alternate) : undefined,
      };
    case "while":
      return { ...statement, test: walk(statement.test), body: rec(statement.body) };
    case "repeat": {
      // The until expression shares the body's scope, including captures by
      // closures in the condition. Include it in every binding/use analysis
      // and carry any resolved renaming back into the actual loop condition.
      // This internal observation statement is never printed or validated.
      const combined=rec({...statement.body,statements:[...statement.body.statements,
        {kind:"expression-stmt",expression:walk(statement.test)}]});
      const tail=combined.statements.at(-1);
      if(tail?.kind!=="expression-stmt")return statement;
      return {...statement,body:{...statement.body,statements:combined.statements.slice(0,-1)},test:tail.expression};
    }
    case "do":
      return { ...statement, body: rec(statement.body) };
    case "numeric-for":
      return {
        ...statement,
        start: walk(statement.start),
        stop: walk(statement.stop),
        step: statement.step ? walk(statement.step) : undefined,
        body: rec(statement.body),
      };
    case "generic-for":
      return { ...statement, iterators: statement.iterators.map(walk), body: rec(statement.body) };
    default:
      return statement;
  }
}

function mapNestedScratch(statement: Statement): Statement {
  return mapNestedFunctionBlocks(statement, foldScratchRegisters);
}

function isPureCallee(expression: Expression): boolean {
  if (expression.kind === "identifier" || expression.kind === "property") {
    return true;
  }
  if (expression.kind === "literal" && typeof expression.value === "string") {
    return true;
  }
  return false;
}

/** Check only the shapes needed by the adjacent fold rules. Binding
 * identity, captures and evaluation order still require their full proof. */
function hasAdjacentScratchCandidate(statements: readonly Statement[]): boolean {
  for (let i = 0; i + 1 < statements.length; i++) {
    const current = statements[i]!, next = statements[i + 1]!;
    if (current.kind === "local" && current.names.length === 1 && current.values.length === 1 &&
        (current.values[0]!.kind === "call" || current.values[0]!.kind === "method-call") &&
        next.kind === "local" && next.values.length === 1 && next.values[0]!.kind === "method-call") return true;
    const assigned = singleGeneratedAssign(current);
    if (!assigned) continue;
    if (current.kind === "local" && next.kind === "return" && next.values.length === 1) return true;
    if (isPureCallee(assigned.value)) {
      const call = singleGeneratedAssign(next);
      if (call && (call.value.kind === "call" || call.value.kind === "method-call")) return true;
    }
  }
  return false;
}

function foldScratchStatements(statements: Statement[]): Statement[] {
  // Overwritten stores are independent of adjacent callee/return folding.
  if (!hasAdjacentScratchCandidate(statements)) return dropOverwrittenGenerated(statements);
  const analysis = scratchBindings(statements);
  const { assignedBindings } = analysis;
  const folded: Statement[] = [];
  for (let i = 0; i < statements.length; i++) {
    const current = statements[i]!;
    const next = statements[i + 1];
    const assigned = singleGeneratedAssign(current);
    const call = next ? singleGeneratedAssign(next) : undefined;
    const binding = assignedBindings.get(current);
    if (current.kind === "local" && current.names.length === 1 && current.values.length === 1 &&
        (current.values[0]!.kind === "call" || current.values[0]!.kind === "method-call") &&
        next?.kind === "local" && next.values.length === 1 && next.values[0]!.kind === "method-call" &&
        binding && !binding.captured && !binding.writes.length && binding.reads.length === 1 &&
        !declaredNames.has(binding.name) && binding.reads[0]!.node === next.values[0]!.object) {
      // Both statements are adjacent and the sole read is the receiver, which
      // Luau evaluates before arguments and the subsequent method lookup. No effect crosses
      // another expression, and receiver context still selects one result.
      folded.push({...next,values:[{...next.values[0]!,object:current.values[0]!}]});
      i++;continue;
    }
    if (current.kind === "local" && assigned && next?.kind === "return" && next.values.length === 1 &&
        binding && !binding.captured && !binding.writes.length && binding.reads.length === 1 &&
        !declaredNames.has(binding.name) && binding.reads[0]!.node === next.values[0] && assigned.value.kind !== "function-expr") {
      // A local initializer clips a call/vararg pack to one result. Keep that
      // adjustment when removing the temporary at its adjacent return.
      const value=assigned.value;
      folded.push({...next,values:[value.kind === "call" || value.kind === "method-call" || value.kind === "vararg"
        ? {kind:"paren",expression:value} : value]});
      i++;continue;
    }
    if (assigned && call && next && binding && !binding.captured &&
        assignedBindings.get(next) === binding && isPureCallee(assigned.value)) {
      // Arguments still evaluate after the first store. Folding must not turn
      // their reads of that local into reads of an outer binding or old value.
      const reads = binding.reads.filter((reference) => reference.statement === next);
      if (call.value.kind === "call" && reads.length === 1 && reads[0]!.node === call.value.callee) {
        folded.push({
          kind: current.kind === "local" ? "local" : "assign",
          ...(current.kind === "local"
            ? { names: [assigned.name], values: [{ ...call.value, callee: assigned.value }] }
            : { targets: [{ kind: "identifier" as const, name: assigned.name }], values: [{ ...call.value, callee: assigned.value }] }),
        } as Statement);
        i += 1;
        continue;
      }
      if (call.value.kind === "method-call" && reads.length === 1 && reads[0]!.node === call.value.object) {
        folded.push({
          kind: current.kind === "local" ? "local" : "assign",
          ...(current.kind === "local"
            ? { names: [assigned.name], values: [{ ...call.value, object: assigned.value }] }
            : { targets: [{ kind: "identifier" as const, name: assigned.name }], values: [{ ...call.value, object: assigned.value }] }),
        } as Statement);
        i += 1;
        continue;
      }
    }
    folded.push(current);
  }
  // Each rewrite consumes two adjacent statements and emits one. If the
  // lengths agree, the original statement identities and lexical proof
  // still describe the exact same sequence. Otherwise resolve again.
  return dropOverwrittenGenerated(folded, folded.length === statements.length ? analysis : undefined);
}

function singleGeneratedAssign(statement: Statement): { name: string; value: Expression } | undefined {
  if (statement.kind === "local" && statement.names.length === 1 && statement.values.length === 1 && isGeneratedName(statement.names[0]!)) {
    return { name: statement.names[0]!, value: statement.values[0]! };
  }
  if (
    statement.kind === "assign" &&
    statement.targets.length === 1 &&
    statement.values.length === 1 &&
    statement.targets[0]?.kind === "identifier" &&
    isGeneratedName(statement.targets[0].name)
  ) {
    return { name: statement.targets[0].name, value: statement.values[0]! };
  }
  return undefined;
}

/** Block-local proof: enclosing bindings and globals are unresolved here and
 * must be retained. Captured locals remain observable after their lexical read
 * sites, including through callbacks and closures returned by an early exit. */
function scratchBindings(statements: Statement[]): {
  assignedBindings: Map<Statement, LexicalBinding>;
} {
  const { bindings } = analyzeBindings({ kind: "block", statements });
  const assignedBindings = new Map<Statement, LexicalBinding>();
  for (const binding of bindings) {
    if (binding.declaration.kind === "local" && binding.declaration.names.length === 1) {
      assignedBindings.set(binding.declaration, binding);
    }
    for (const { statement, node } of binding.writes) {
      if (statement.kind === "assign" && statement.targets.length === 1 && statement.targets[0] === node) {
        assignedBindings.set(statement, binding);
      }
    }
  }
  return { assignedBindings };
}

function dropOverwrittenGenerated(statements: Statement[], analysis?: ReturnType<typeof scratchBindings>): Statement[] {
  // A last statement cannot be overwritten in this block. Do not resolve
  // bindings at all if every earlier statement fails a necessary condition.
  let hasDiscardableStore = false;
  for (let i = 0; i + 1 < statements.length; i++) {
    const assigned = singleGeneratedAssign(statements[i]!);
    if (assigned && isDiscardableInitializer(assigned.value)) { hasDiscardableStore = true; break; }
  }
  if (!hasDiscardableStore) return statements;
  const { assignedBindings } = analysis ?? scratchBindings(statements);
  // The binding analysis already owns the original read identities. Most
  // queried bindings have only a short read list; cache long ones only if
  // the forward proof actually needs them, instead of indexing every read.
  let longReads: Map<LexicalBinding, Set<Statement>> | undefined;
  const readsBinding = (statement: Statement, binding: LexicalBinding): boolean => {
    if (binding.reads.length <= 8) {
      for (const ref of binding.reads) if (ref.statement === statement) return true;
      return false;
    }
    longReads ??= new Map();
    let reads = longReads.get(binding);
    if (!reads) {
      reads = new Set();
      for (const ref of binding.reads) reads.add(ref.statement);
      longReads.set(binding, reads);
    }
    return reads.has(statement);
  };
  const out: Statement[] = [];
  const items = [...statements];
  // The slow scan can cross only resolved stores of read-free values.
  // Index the first candidate per binding up to the next barrier. The
  // barrier itself can still overwrite that binding, but only if it
  // does not read it (checked at the original forward decision point).
  const crossesStore = (statement: Statement): boolean =>
    (statement.kind === "local" || statement.kind === "assign") &&
    (statement.kind === "local" || assignedBindings.has(statement)) &&
    statement.values.every(isDiscardableInitializer);
  let indexed: Int32Array | undefined;
  if (items.length >= 128) {
    indexed = new Int32Array(items.length).fill(-1);
    const next = new Map<LexicalBinding, number>();
    for (let i = items.length - 1; i >= 0; i--) {
      const statement = items[i]!;
      const binding = assignedBindings.get(statement);
      const candidate = binding && singleGeneratedAssign(statement);
      if (binding && candidate) indexed[i] = next.get(binding) ?? -1;
      if (!crossesStore(statement)) next.clear();
      if (binding && candidate) next.set(binding, i);
    }
  }
  for (let i = 0; i < items.length; i++) {
    const assigned = singleGeneratedAssign(items[i]!);
    const binding = assignedBindings.get(items[i]!);
    if (!assigned || !binding || binding.captured || !isDiscardableInitializer(assigned.value)) {
      out.push(items[i]!);
      continue;
    }
    // Converting the indexed target from an assignment to a declaration
    // leaves its value, binding and barrier classification unchanged.
    let overwrite = indexed?.[i] ?? -1;
    if (indexed) {
      if (overwrite >= 0 && readsBinding(items[overwrite]!,binding)) overwrite = -1;
    } else {
      for (let j = i + 1; j < items.length; j++) {
        const statement = items[j]!;
        if (readsBinding(statement,binding)) break;
        if (singleGeneratedAssign(statement) && assignedBindings.get(statement) === binding) {
          overwrite = j;
          break;
        }
        if (!crossesStore(statement)) break;
      }
    }
    if (overwrite >= 0) {
      if (items[i]!.kind === "local" && items[overwrite]!.kind === "assign") {
        const later = singleGeneratedAssign(items[overwrite]!)!;
        const declaration: Statement = { kind: "local", names: [assigned.name], values: [later.value] };
        assignedBindings.set(declaration, binding);
        items[overwrite] = declaration;
      }
      continue;
    }
    out.push(items[i]!);
  }
  return out;
}

/** Literals and recursively inert constructors cannot observe a prior store.
 * Computed keys must be valid literals: nil/NaN keys can throw before the
 * overwrite. Identifier reads can invoke an environment __index metamethod. */
function isDiscardableInitializer(expression: Expression): boolean {
  if (expression.kind === "literal") return true;
  return expression.kind === "table" && expression.fields.every(field =>
    (!field.key || (field.key.kind === "literal" && field.key.value !== null &&
      !(typeof field.key.value === "number" && Number.isNaN(field.key.value)))) &&
    isDiscardableInitializer(field.value));
}

function exprReadsName(expression: Expression, name: string): boolean {
  switch (expression.kind) {
    case "identifier":
      return expression.name === name;
    case "unary":
      return exprReadsName(expression.argument, name);
    case "binary":
      return exprReadsName(expression.left, name) || exprReadsName(expression.right, name);
    case "call":
      return exprReadsName(expression.callee, name) || expression.args.some((arg) => exprReadsName(arg, name));
    case "method-call":
      return exprReadsName(expression.object, name) || expression.args.some((arg) => exprReadsName(arg, name));
    case "index":
      return exprReadsName(expression.table, name) || exprReadsName(expression.key, name);
    case "property":
      return exprReadsName(expression.object, name);
    case "table":
      return expression.fields.some((field) => (field.key ? exprReadsName(field.key, name) : false) || exprReadsName(field.value, name));
    case "function-expr":
      // A nested closure can capture this local even if no outer statement
      // reads it directly. Do not discard its initial value before capture.
      return expression.body.statements.some((statement) => statementReadsName(statement, name));
    case "interp":
      return expression.parts.some((part) =>
        part.kind === "expr" && typeof part.value !== "string" && exprReadsName(part.value, name),
      );
    case "paren":
      return exprReadsName(expression.expression, name);
    case "if-expr":
      return (
        exprReadsName(expression.test, name) ||
        exprReadsName(expression.consequent, name) ||
        expression.branches.some((branch) => exprReadsName(branch.test, name) || exprReadsName(branch.value, name)) ||
        exprReadsName(expression.alternate, name)
      );
    default:
      return false;
  }
}

/** Merge empty generated accumulators onto an earlier `local x = 0` in the same function. */
function coalesceAccumulators(body: Block): Block {
  return { kind: "block", statements: coalesceInStatements(body.statements.map(mapNestedCoalesce)) };
}

function mapNestedCoalesce(statement: Statement): Statement {
  return mapNestedFunctionBlocks(statement, coalesceAccumulators);
}

function isZeroOrEmptyLocal(statement: Statement): { name: string } | undefined {
  if (statement.kind !== "local" || statement.names.length !== 1 || !isGeneratedName(statement.names[0]!)) {
    return undefined;
  }
  if (statement.values.length === 0) {
    return { name: statement.names[0]! };
  }
  if (statement.values.length === 1 && statement.values[0]?.kind === "literal" && statement.values[0].value === 0) {
    return { name: statement.names[0]! };
  }
  return undefined;
}

/** Index the same preorder used by nameUsedAfterDecl. Reads in a
 * contained function count at its enclosing statement. Control blocks
 * have their own traversal positions; tests, including repeat-until,
 * count at the control statement rather than at the end of its body. */
function indexAccumulatorUse(statements: Statement[], names: readonly string[],
  bindingOf: (name: string) => LexicalBinding | undefined): { first: Map<string, number>; last: Map<string, number> } {
  const candidates = new Set(names);
  const first = new Map<string, number>(), last = new Map<string, number>(), positions = new Map<Statement, number>();
  let position = 0;
  const walk = (items: readonly Statement[]): void => {
    for (const statement of items) {
      const here = position++;
      positions.set(statement, here);
      const declaration = isZeroOrEmptyLocal(statement);
      if (declaration && !first.has(declaration.name)) first.set(declaration.name, here);
      visitStatementReads(statement, name => { if (candidates.has(name)) last.set(name, here); }, true);
      switch (statement.kind) {
        case "if":
          walk(statement.consequent.statements);
          for (const branch of statement.branches) walk(branch.body.statements);
          if (statement.alternate) walk(statement.alternate.statements);
          break;
        case "while": case "repeat": case "do": case "numeric-for": case "generic-for":
          walk(statement.body.statements);
          break;
      }
    }
  };
  walk(statements);
  for (const name of candidates) {
    const binding = bindingOf(name);
    if (!binding) continue;
    for (const {statement} of binding.writes) {
      const at = positions.get(statement);
      if (at !== undefined && at > (last.get(name) ?? -1)) last.set(name, at);
    }
  }
  return { first, last };
}

function coalesceInStatements(statements: Statement[]): Statement[] {
  const empties: string[] = [];
  gatherEmptyGenerated(statements, empties);
  if (empties.length < 2) return statements;
  const rename = new Map<string, string>();
  const root: Block = { kind: "block", statements };
  const { bindings } = analyzeBindings(root);
  const byName=new Map<string,LexicalBinding|undefined>();
  for(const binding of bindings)byName.set(binding.name,byName.has(binding.name)?undefined:binding);
  const bindingOf = (name: string) => byName.get(name);
  let acc: string | undefined;
  let members: string[] = [];
  const useIndex = empties.length >= 8 ? indexAccumulatorUse(statements, empties, bindingOf) : undefined;
  let lastGroupUse = -1;
  for (const name of empties) {
    const binding = bindingOf(name);
    // Captures outlive their lexical last use; duplicate spellings may denote
    // different bindings. Neither can be coalesced by a name-based rewrite.
    if (!binding || binding.captured) continue;
    if (!acc) {
      acc = name;
      members = [name];
      lastGroupUse = useIndex?.last.get(name) ?? -1;
      continue;
    }
    const owner = bindingOf(acc)!;
    // A loop body starts a fresh lexical lifetime on each iteration. Its
    // final temporary cannot overwrite a counter still read by the next
    // header (or by repeat's until), even if it follows the last textual use.
    // Keep storage sharing inside one declaration scope.
    if (owner.scope !== binding.scope ||
        (useIndex ? lastGroupUse > useIndex.first.get(name)! :
          members.some(member => nameUsedAfterDecl(statements, member, name,
            new Set(bindingOf(member)!.writes.map(write => write.statement)))))) {
      acc = name;
      members = [name];
      lastGroupUse = useIndex?.last.get(name) ?? -1;
      continue;
    }
    rename.set(name, acc);
    members.push(name);
    lastGroupUse = Math.max(lastGroupUse, useIndex?.last.get(name) ?? -1);
  }
  if (rename.size === 0) {
    return statements;
  }
  // Replace the resolved reads AND writes, including do/interpolation slots.
  // Spelling-based walkers can silently omit a container or rename a shadow.
  const replacements = new Map<object, object>();
  const declarationRoots: Array<{statement: Extract<Statement, {kind: "function-decl"}>; name: string}> = [];
  for (const [old, name] of rename) {
    const binding = bindingOf(old)!;
    for (const reference of [...binding.reads, ...binding.writes]) {
      replacements.set(reference.node, {...reference.node, name});
      if (reference.declarationRoot && reference.statement.kind === "function-decl") {
        declarationRoots.push({statement: reference.statement,
          name: name + reference.statement.name.slice(old.length)});
      }
    }
  }
  for (const {statement, name} of declarationRoots) {
    replacements.set(statement, {...statement, name, body: replaceReferences(statement.body, replacements)});
  }
  return dropRenamedLocals(replaceReferences(statements, replacements), rename);
}

function gatherEmptyGenerated(statements: Statement[], out: string[]): void {
  for (const statement of statements) {
    const found = isZeroOrEmptyLocal(statement);
    if (found) {
      out.push(found.name);
    }
    switch (statement.kind) {
      case "if":
        gatherEmptyGenerated(statement.consequent.statements, out);
        statement.branches.forEach((branch) => gatherEmptyGenerated(branch.body.statements, out));
        if (statement.alternate) {
          gatherEmptyGenerated(statement.alternate.statements, out);
        }
        break;
      case "while":
      case "repeat":
      case "do":
      case "numeric-for":
      case "generic-for":
        gatherEmptyGenerated(statement.body.statements, out);
        break;
      default:
        break;
    }
  }
}

function nameUsedAfterDecl(statements: Statement[], acc: string, afterName: string,
  writes: ReadonlySet<Statement>): boolean {
  let seen = false;
  const walk = (items: Statement[]): boolean => {
    for (const item of items) {
      const found = isZeroOrEmptyLocal(item);
      if (found?.name === afterName) {
        seen = true;
        continue;
      }
      // A write-only later use of the old binding can still overwrite
      // the live replacement. Last-read analysis alone is not enough.
      if (seen && (writes.has(item) || statementReadsName(item, acc))) {
        return true;
      }
      switch (item.kind) {
        case "if":
          if (walk(item.consequent.statements)) {
            return true;
          }
          for (const branch of item.branches) {
            if (walk(branch.body.statements)) {
              return true;
            }
          }
          if (item.alternate && walk(item.alternate.statements)) {
            return true;
          }
          break;
        case "while":
        case "repeat":
        case "do":
        case "numeric-for":
        case "generic-for":
          if (walk(item.body.statements)) {
            return true;
          }
          break;
        default:
          break;
      }
    }
    return false;
  };
  return walk(statements);
}

function dropRenamedLocals(statements: Statement[], rename: Map<string, string>): Statement[] {
  const mapped = (items: Statement[]): Statement[] =>
    items.flatMap((item): Statement[] => {
      if (item.kind === "local" && item.names.length === 1 && rename.has(item.names[0]!)) {
        // A new accumulator initialization is still an observable write.
        // In particular, +0 and -0 compare equal but have different reciprocals.
        return item.values.length === 0 ? [] : [{
          kind: "assign", targets: [{ kind: "identifier", name: rename.get(item.names[0]!)! }], values: item.values,
        }];
      }
      switch (item.kind) {
        case "if":
          return [
            {
              ...item,
              consequent: { kind: "block", statements: mapped(item.consequent.statements) },
              branches: item.branches.map((branch) => ({ ...branch, body: { kind: "block", statements: mapped(branch.body.statements) } })),
              alternate: item.alternate ? { kind: "block", statements: mapped(item.alternate.statements) } : undefined,
            },
          ];
        case "while":
        case "repeat":
        case "do":
        case "numeric-for":
        case "generic-for":
          return [{ ...item, body: { kind: "block", statements: mapped(item.body.statements) } }];
        default:
          return [item];
      }
    });
  return mapped(statements);
}

function statementReadsName(statement: Statement, name: string): boolean {
  let read = false;
  visitStatementReads(statement, spelling => { if (spelling === name) read = true; });
  return read;
}

function visitStatementReads(statement: Statement, visitName: (name: string) => void, shallow = false): void {
  const visitExpr = (expression: Expression): void => {
    if (expression.kind === "identifier") visitName(expression.name);
    switch (expression.kind) {
      case "unary":
        visitExpr(expression.argument);
        break;
      case "binary":
        visitExpr(expression.left);
        visitExpr(expression.right);
        break;
      case "call":
        visitExpr(expression.callee);
        expression.args.forEach(visitExpr);
        break;
      case "method-call":
        visitExpr(expression.object);
        expression.args.forEach(visitExpr);
        break;
      case "index":
        visitExpr(expression.table);
        visitExpr(expression.key);
        break;
      case "property":
        visitExpr(expression.object);
        break;
      case "table":
        expression.fields.forEach((field) => {
          if (field.key) {
            visitExpr(field.key);
          }
          visitExpr(field.value);
        });
        break;
      case "function-expr":
        expression.body.statements.forEach(visitStmt);
        break;
      case "interp":
        expression.parts.forEach((part) => {
          if (part.kind === "expr" && typeof part.value !== "string") {
            visitExpr(part.value);
          }
        });
        break;
      case "paren":
        visitExpr(expression.expression);
        break;
      case "if-expr":
        visitExpr(expression.test);
        visitExpr(expression.consequent);
        expression.branches.forEach((branch) => {
          visitExpr(branch.test);
          visitExpr(branch.value);
        });
        visitExpr(expression.alternate);
        break;
      default:
        break;
    }
  };
  const visitStmt = (item: Statement): void => {
    const skipBody = shallow && item === statement;
    switch (item.kind) {
      case "local":
        item.values.forEach(visitExpr);
        break;
      case "assign":
        item.targets.forEach((target) => {
          if (target.kind !== "identifier") {
            visitExpr(target);
          }
        });
        item.values.forEach(visitExpr);
        break;
      case "compound-assign":
        // Compound assignment reads the old value before writing the new one.
        visitExpr(item.target);
        visitExpr(item.value);
        break;
      case "expression-stmt":
        visitExpr(item.expression);
        break;
      case "return":
        item.values.forEach(visitExpr);
        break;
      case "if":
        visitExpr(item.test);
        if (!skipBody) item.consequent.statements.forEach(visitStmt);
        item.branches.forEach((branch) => {
          visitExpr(branch.test);
          if (!skipBody) branch.body.statements.forEach(visitStmt);
        });
        if (!skipBody) item.alternate?.statements.forEach(visitStmt);
        break;
      case "while":
        visitExpr(item.test);
        if (!skipBody) item.body.statements.forEach(visitStmt);
        break;
      case "repeat":
        if (!skipBody) item.body.statements.forEach(visitStmt);
        visitExpr(item.test);
        break;
      case "numeric-for":
        visitExpr(item.start);
        visitExpr(item.stop);
        item.step && visitExpr(item.step);
        if (!skipBody) item.body.statements.forEach(visitStmt);
        break;
      case "generic-for":
        item.iterators.forEach(visitExpr);
        if (!skipBody) item.body.statements.forEach(visitStmt);
        break;
      case "function-decl":
        item.body.statements.forEach(visitStmt);
        break;
      case "do":
        if (!skipBody) item.body.statements.forEach(visitStmt);
        break;
      default:
        break;
    }
  };
  visitStmt(statement);
}

function inlineOwnedTables(body: Block): Block {
  return { kind: "block", statements: inlineStatements(body.statements.map(mapNestedInline)) };
}

function mapNestedInline(statement: Statement): Statement {
  return mapNestedFunctionBlocks(statement, inlineOwnedTables);
}

function inlineStatements(statements: Statement[]): Statement[] {
  // Nested blocks have already been processed separately. This pass can
  // only inline a constructor declared as a single local in this block.
  if (!statements.some(s => s.kind === "local" && s.names.length === 1 &&
    s.values.length === 1 && s.values[0]?.kind === "table")) return statements;
  let body: Block = {kind: "block", statements};
  let exclusiveTree:boolean|undefined, treeChecks=2;
  let budget=100_000;
  for (;;) {
    const {bindings}=analyzeBindings(body);
    const positions=new Map<Statement,number>();
    for(let i=0;i<body.statements.length;i++)positions.set(body.statements[i]!,i);
    // Literal-only candidates need neither reader identities nor shadow slots.
    // Build both from the same unchanged binding snapshot on the first read.
    let lookup: {
      owners: Map<Expression,(typeof bindings)[number]>;
      shadows: Map<string,number[]>;
    } | undefined;
    const lexicalLookup = () => {
      if(lookup)return lookup;
      const owners=new Map<Expression,(typeof bindings)[number]>();
      const shadows=new Map<string,number[]>();
      for(const binding of bindings) {
        for(const ref of binding.reads)owners.set(ref.node,binding);
        const position=positions.get(binding.declaration as Statement);
        if(binding.scope!==body || position===undefined)continue;
        const list=shadows.get(binding.name) ?? [];
        list.push(position);shadows.set(binding.name,list);
      }
      return lookup={owners,shadows};
    };
    const removed = new Set<number>();
    const changed = new Map<number, Statement>();
    const current = (position: number) => changed.get(position) ?? body.statements[position]!;
    const finish = () => changed.size
      ? body.statements.flatMap((statement, i) => removed.has(i) ? [] : [changed.get(i) ?? statement])
      : body.statements;
    // Field reads and calls stay at their original evaluation point. A local
    // identifier is safe only when its cell never changes and is not shadowed
    // between the constructor and its destination.
    const stableTable = (value: Expression, from:number, to:number): boolean => {
      if(--budget<0)return false;
      if(value.kind === "literal")return true;
      if(value.kind === "identifier") {
        const {owners,shadows}=lexicalLookup();
        const owner=owners.get(value);
        return !!owner && owner.declaration.kind === "local" && !owner.writes.length &&
          !(shadows.get(owner.name) ?? []).some(position=>position>from && position<to && !removed.has(position));
      }
      return value.kind === "table" && value.fields.every(f =>
        (!f.key || (f.key.kind === "literal" && f.key.value !== null &&
          !(typeof f.key.value === "number" && Number.isNaN(f.key.value)))) && stableTable(f.value,from,to));
    };
    const constructorField = (value:Expression,node:Expression):boolean => value.kind === "table" &&
      value.fields.some(field=>field.value===node || constructorField(field.value,node));
    const contains = (tree:unknown,node:Expression):boolean => tree===node || !!tree && typeof tree==='object' &&
      Object.values(tree).some(value=>contains(value,node));
    const tablePrefix = (tree:unknown,node:Expression):boolean => {
      if(!tree || typeof tree!=='object')return false;
      const value=tree as Expression | Statement;
      if(value.kind==='assign' && value.targets.some(target=>contains(target,node)))return true;
      if(value.kind==='compound-assign' && contains(value.target,node))return true;
      if(value.kind==='call' && contains(value.callee,node))return true;
      if(value.kind==='method-call' && contains(value.object,node))return true;
      return Object.values(tree).some(child=>tablePrefix(child,node));
    };
    // Multiple constructor candidates can feed the same large statement.
    // Index protected operand identities and identifier paths once rather
    // than walking the whole statement for each candidate.
    const prefixChecks = new Map<number, {protected: WeakSet<object>; paths: WeakMap<object, ReplacementPath>} | false>();
    const isTablePrefix = (to: number, target: Statement, node: Expression): boolean => {
      const cached = prefixChecks.get(to);
      if (cached) return cached.protected.has(node);
      if (cached === undefined) {
        prefixChecks.set(to, false);
        return tablePrefix(target, node);
      }
      const found = new WeakSet<object>();
      const paths = new WeakMap<object, ReplacementPath>();
      const visited = new WeakSet<object>();
      const inPrefix = new WeakSet<object>();
      const work: Array<{tree: unknown; prefix: boolean; path?: ReplacementPath}> = [{tree: target, prefix: false}];
      while (work.length) {
        const {tree, prefix, path} = work.pop()!;
        if (!tree || typeof tree !== "object") continue;
        const seen = prefix ? inPrefix : visited;
        if (seen.has(tree)) continue;
        seen.add(tree);
        const obj = tree as Record<string, unknown>;
        if (obj.kind === "identifier") {
          if (prefix) found.add(tree);
          if (path) paths.set(tree, path);
        }
        for (const key of Object.keys(obj)) {
          const child = obj[key];
          if (child && typeof child === "object") work.push({
            tree: child,
            prefix: prefix || (obj.kind === "call" && key === "callee") ||
              (obj.kind === "method-call" && key === "object") ||
              (obj.kind === "assign" && key === "targets") ||
              (obj.kind === "compound-assign" && key === "target"),
            path: {key, previous: path},
          });
        }
      }
      prefixChecks.set(to, {protected: found, paths});
      return found.has(node);
    };
    // Moving an immutable local read preserves its lexical owner (proved
    // by stableTable). Its use position may change, so only reuse the
    // binding analysis if that owner cannot ever be a source candidate:
    // replacing an inner identifier cannot turn its initializer into a
    // table, and a non-identifier root cannot itself be the replaced node.
    const stableNonCandidateReads = (value: Expression): boolean => {
      if (value.kind === "literal") return true;
      if (value.kind === "identifier") {
        const owner = lexicalLookup().owners.get(value);
        if (!owner || owner.declaration.kind !== "local") return false;
        if (owner.scope !== body) return true;
        const {names, values} = owner.declaration;
        return names.length !== 1 || values.length !== 1 ||
          (values[0]!.kind !== "table" && values[0]!.kind !== "identifier");
      }
      return value.kind === "table" && value.fields.every(field =>
        (!field.key || field.key.kind === "literal") && stableNonCandidateReads(field.value));
    };
    // Incremental replacements preserve candidate use identities and
    // their statement positions. Index the eligible scope and position pairs
    // once per binding graph instead of revisiting nested bindings each time.
    const candidates: Array<{binding:(typeof bindings)[number]; from:number; to:number; use:(typeof bindings)[number]["reads"][number]}> = [];
    for (const binding of bindings) {
      if (binding.scope !== body) continue;
      const declaration = binding.declaration;
      const value = declaration.kind === "local" && declaration.names.length === 1 &&
        declaration.values.length === 1 ? declaration.values[0] : undefined;
      // Replacing an identifier use can turn that entire initializer into
      // a table. No other root expression can change its kind in this epoch.
      if (value?.kind !== "table" && value?.kind !== "identifier") continue;
      const from = positions.get(binding.declaration as Statement);
      const use = binding.reads[0];
      const to = use && positions.get(use.statement);
      if (use && from !== undefined && to !== undefined && to > from) candidates.push({binding, from, to, use});
    }
    // Keep candidate order, but retire endpoints that disappeared from
    // this binding graph. Removed positions cannot become live again until
    // the outer loop builds a new binding graph.
    let head = 0;
    const next = new Int32Array(candidates.length);
    for (let i = 0; i < next.length; i++) next[i] = i + 1;
    for (;;) {
      let match: {from: number; to: number; node: Expression; initializer: Expression} | undefined;
      let previous = -1;
      for (let i = head; i < next.length; i = next[i]!) {
        const {binding, from, to, use} = candidates[i]!;
        if (removed.has(from) || removed.has(to)) {
          if (previous < 0) head = next[i]!;
          else next[previous] = next[i]!;
          continue;
        }
        previous = i;
        const s=current(from), target=current(to);
        if(s.kind!=="local" || s.names.length!==1 || s.values.length!==1 || s.values[0]?.kind!=="table" ||
          !(isGeneratedName(binding.name) || target.kind==="local" &&
            target.values.some(value=>constructorField(value,use.node))) ||
          !stableTable(s.values[0],from,to) || binding.reads.length!==1 ||
          binding.writes.length!==0 || binding.captured || use.scope!==body ||
          target.kind==="while" || target.kind==="repeat" || target.kind==="function-decl" ||
          isTablePrefix(to,target,use.node)) continue;
        match={from,to,node:use.node,initializer:s.values[0]};
        break;
      }
      if(!match)return finish();
      const {from,to,node,initializer}=match;
      exclusiveTree??=treeChecks-->0&&hasExclusiveNodes(body);
      if(exclusiveTree && stableNonCandidateReads(initializer)) {
        // Its deleted declaration had a unique reference and no writes or
        // captures. Any moved reads keep their owners and cannot affect the
        // candidate scan. Ignore the removed local in later shadow checks.
        const target=current(to);
        const cached=prefixChecks.get(to);
        const path=cached ? cached.paths.get(node) : undefined;
        const replacement=(path ? replaceIndexedNode(target,node,initializer,path) : undefined) ??
          replaceOneNode(target,node,initializer);
        if(replacement!==undefined) {
          removed.add(from);
          // This stable initializer has no calls or candidate owner reads,
          // and no other node in the original target changes position. The
          // cached operand membership and paths still describe other candidates.
          changed.set(to,replacement);
          continue;
        }
      }
      const declaration=current(from), target=current(to);
      const remaining=finish().filter(s=>s!==declaration);
      const replacements = new Map<Expression, Expression>([[node,initializer]]);
      if(exclusiveTree) {
        const replaced=replaceReferences(target,replacements);
        body={kind:"block",statements:remaining.map(s=>s===target?replaced:s)};
      } else {
        // Shared identities still require whole-tree substitution. This
        // deep clone makes every non-replaced object unique. If the inserted
        // initializer is itself exclusive and was inserted only once, the
        // resulting tree is exclusive without counting its entire size again.
        let insertions=0;
        body=replaceReferences({kind:"block",statements:remaining},replacements,()=>{insertions++;});
        exclusiveTree=insertions===1 && hasExclusiveNodes(initializer) ? true : undefined;
      }
      break;
    }
  }
}

interface ReplacementPath {
  key:string;
  previous?:ReplacementPath;
}

function replaceIndexedNode<T>(tree:T,node:Expression,replacement:Expression,path:ReplacementPath):T | undefined {
  const reverse:string[]=[];
  for(let p:ReplacementPath|undefined=path;p;p=p.previous)reverse.push(p.key);
  const copy=(value:unknown, at:number):unknown=>{
    if(at<0)return value===node ? replacement : undefined;
    if(!value || typeof value!=="object")return undefined;
    const key=reverse[at]!, record=value as Record<string,unknown>;
    if(!Object.hasOwn(record,key))return undefined;
    const updated=copy(record[key],at-1);
    if(updated===undefined)return undefined;
    if(Array.isArray(value)) {
      const array=value.slice();
      Object.defineProperty(array,key,{value:updated,enumerable:true,configurable:true,writable:true});
      return array;
    }
    return {...record,[key]:updated};
  };
  return copy(tree,reverse.length-1) as T | undefined;
}

/** Copy only the ancestor path, so resolver records for other identifiers
 * inside the destination remain valid. Caller has proved node uniqueness. */
function replaceOneNode<T>(tree: T, node: Expression, replacement: Expression): T | undefined {
  if (tree===node) return replacement as T;
  if (!tree || typeof tree!=="object") return undefined;
  const record=tree as Record<string,unknown>;
  for(const key of Object.keys(record)) {
    const child=replaceOneNode(record[key],node,replacement);
    if(child===undefined) continue;
    if(Array.isArray(tree)) {
      const result=tree.slice();
      Object.defineProperty(result,key,{value:child,enumerable:true,configurable:true,writable:true});
      return result as T;
    }
    return {...record,[key]:child} as T;
  }
  return undefined;
}

function hasExclusiveNodes(root:unknown):boolean {
  const stack:unknown[]=[root], seen=new WeakSet<object>();
  let budget=250000;
  while(stack.length){
    const next=stack.pop();
    if(!next||typeof next!=="object")continue;
    if(--budget<0||seen.has(next))return false;
    seen.add(next);
    for(const child of Object.values(next))if(child&&typeof child==="object")stack.push(child);
  }
  return true;
}

interface Binding {
  id: number;
  name: string;
  kind: "local" | "param" | "loop";
  depth: number;
  hint?: string;
  compoundAdds: number;
  incrementOnes: number;
  compoundSubs: number;
  assignedNot: boolean;
  returned: boolean;
  emptyTable?: boolean;
  resultHint?: string;
  functionName?: boolean;
  captured: boolean;
  whileCountdown: boolean;
  repeatCount: boolean;
  exportField?: string;
  classTable: boolean;
  forNest: number;
  ipairs: boolean;
  /** A convention used only when nothing is known about the binding. */
  weakHint?: string;
  /** Strongest role seen at a use: an API argument slot or a field it fills. */
  evidence?: { name: string; score: number };
  uses: UseSummary;
  /** Shape of a table initializer. */
  tableKind?: "empty" | "list" | "record";
  /** Assigned through a non-literal key: `t[k] = v`. */
  keyedWrites: number;
  booleanInit: boolean;
}

function note(binding: Binding | undefined, name: string | undefined, score: number): void {
  if (!binding || !name || !isValidIdentifier(name)) return;
  if (!binding.evidence || score > binding.evidence.score) binding.evidence = { name, score };
}

function renameChunk(ast: Chunk): Chunk {
  const bindings: Binding[] = [];
  const captures = new Map<Block, Set<string>>();
  const { globals } = summarizeBindings(ast.body, captures);
  const methodCaptures = new Set<Binding>();
  collect(ast.body.statements, { bindings, captures, methodCaptures }, [new Map()], 0, 0);
  const names = allocate(bindings);
  // A colon declaration introduces a fixed receiver even if its body never
  // reads it. An outer binding forwarded through that declaration cannot be self.
  for (const binding of methodCaptures) {
    if (names.get(binding.id) === "self") names.set(binding.id, binding.name);
  }
  // Inferred names must not force later explicit bindings (especially function
  // names observable through debug.info) to acquire allocator suffixes.
  const reservedNames = new Set(bindings.filter(binding =>
    binding.functionName || debugNames.has(binding.name) ||
    (!isGeneratedName(binding.name) && !workingNames.has(binding.name))).map(binding => binding.name));
  const state: ApplyState = { next: 0, globals, reservedNames, captures, allocators: [new NameAllocator()] };
  return { kind: "chunk", body: applyBlock(ast.body, names, [new Map()], state) };
}

function collect(
  statements: Statement[],
  context: { bindings: Binding[]; captures: Map<Block, Set<string>>; methodCaptures: Set<Binding> },
  scopes: Array<Map<string, Binding>>,
  depth: number,
  forNest: number,
  functionResultHint?: string,
  inMethod = false,
): void {
  const { bindings } = context;
  const initializerContext = {
    atRoot: depth === 0,
    inMethod,
    nameOf: (identifier: string): string | undefined => {
      const binding = lookup(identifier);
      if (!binding) return undefined;
      return binding.hint ?? (isGeneratedName(binding.name) || isPlaceholderParam(binding.name) ? undefined : stemOf(binding.name));
    },
  };
  const lookup = (name: string): Binding | undefined => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      const found = scopes[i]!.get(name);
      if (found) return found;
    }
    return undefined;
  };
  const declare = (name: string, kind: Binding["kind"], extra: Partial<Binding> = {}): Binding => {
    const binding: Binding = {
      id: bindings.length,
      name,
      kind,
      depth,
      compoundAdds: 0,
      compoundSubs: 0,
      assignedNot: false,
      returned: false,
      captured: false,
      whileCountdown: false,
      repeatCount: false,
      classTable: false,
      forNest,
      ipairs: false,
      uses: emptyUseSummary(),
      keyedWrites: 0,
      booleanInit: false,
      ...extra,
      incrementOnes: extra.incrementOnes ?? 0,
    };
    bindings.push(binding);
    scopes[scopes.length - 1]!.set(name, binding);
    return binding;
  };
  const resolve = (name: string): Binding | undefined => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      const found = scopes[i]!.get(name);
      if (found) {
        if (found.depth < depth) {
          found.captured = true;
        }
        return found;
      }
    }
    return undefined;
  };
  const visitExpr = (expression: Expression): void => {
    switch (expression.kind) {
      case "identifier":
        resolve(expression.name);
        break;
      case "unary":
        visitExpr(expression.argument);
        if (expression.op === "#" && expression.argument.kind === "identifier") {
          const measured = resolve(expression.argument.name);
          if (measured) measured.uses.measured = true;
        }
        break;
      case "binary":
        visitExpr(expression.left);
        visitExpr(expression.right);
        if (expression.op === "or" && expression.left.kind === "identifier" &&
            expression.right.kind === "table" && expression.right.fields.length === 0) {
          const defaulted = resolve(expression.left.name);
          if (defaulted) defaulted.uses.defaultsToTable = true;
        }
        break;
      case "call": {
        visitExpr(expression.callee);
        expression.args.forEach(visitExpr);
        if (expression.callee.kind === "identifier") {
          const called = resolve(expression.callee.name);
          if (called) called.uses.called = true;
          if ((expression.callee.name === "pairs" || expression.callee.name === "next") && expression.args[0]?.kind === "identifier") {
            const iterated = resolve(expression.args[0].name);
            if (iterated) iterated.uses.iterated = true;
          }
        }
        expression.args.forEach((arg, index) => {
          if (arg.kind === "identifier" &&
              !(expression.callee.kind === "identifier" && expression.callee.name === "ipairs" && lookup("ipairs"))) {
            note(resolve(arg.name), argumentSlot(expression, index), 43);
          }
        });
        const first = expression.args[0];
        if (first?.kind === "identifier") {
          const binding = resolve(first.name);
          if (binding?.kind === "param" && !binding.hint) {
            if (expression.callee.kind === "identifier" && /^(makePayload|makeAccumulator|loopStress)$/.test(expression.callee.name)) {
              binding.hint = "seed";
            }

          }
        }
        break;
      }
      case "method-call":
        visitExpr(expression.object);
        expression.args.forEach(visitExpr);
        if (expression.object.kind === "identifier") {
          const receiver = resolve(expression.object.name);
          if (receiver) {
            if (expression.name === "Disconnect") receiver.uses.disconnects = true;
            else if (INSTANCE_METHODS.has(expression.name)) receiver.uses.instanceMethod = true;
            else if (STRING_METHODS.has(expression.name)) receiver.uses.stringMethod = true;
            else receiver.uses.otherMethod = true;
          }
        }
        expression.args.forEach((arg, index) => {
          if (arg.kind !== "identifier") return;
          note(resolve(arg.name), argumentSlot(expression, index), 43);
          const key = expression.args[0];
          if (expression.name === "SetAttribute" && index === 1 && key?.kind === "literal" && typeof key.value === "string") {
            note(resolve(arg.name), nameFromFieldKey(key.value), 47);
          }
        });
        break;
      case "index":
        visitExpr(expression.table);
        visitExpr(expression.key);
        if (expression.table.kind === "identifier") {
          const indexed = resolve(expression.table.name);
          const key = expression.key;
          if (indexed && ((key.kind === "literal" && typeof key.value === "number") ||
              (key.kind === "identifier" && lookup(key.name)?.kind === "loop"))) indexed.uses.indexedByNumber = true;
        }
        break;
      case "property":
        visitExpr(expression.object);
        if (expression.object.kind === "identifier") resolve(expression.object.name)?.uses.fields.add(expression.name);
        break;
      case "table":
        expression.fields.forEach((field) => {
          if (field.key) {
            visitExpr(field.key);
          }
          visitExpr(field.value);
          if (field.name && field.value.kind === "identifier" && !field.name.startsWith("_")) {
            const exported = resolve(field.value.name);
            note(exported, nameFromFieldKey(field.name), 48);
            if (exported && !exported.exportField) {
              exported.exportField = field.name;
            }
          }
        });
        break;
      case "function-expr": {
        scopes.push(new Map());
        const hints = paramHintsFor("", expression.params);
        expression.params.forEach((param, index) => declare(param, "param", hints[index] ?? {}));
        collect(expression.body.statements, context, scopes, depth + 1, 0, undefined, inMethod);
        scopes.pop();
        break;
      }
      case "interp":
        for (const part of expression.parts) {
          if (part.kind === "expr" && typeof part.value !== "string") visitExpr(part.value);
        }
        break;
      case "paren":
        visitExpr(expression.expression);
        break;
      case "if-expr":
        visitExpr(expression.test);
        visitExpr(expression.consequent);
        expression.branches.forEach((branch) => {
          visitExpr(branch.test);
          visitExpr(branch.value);
        });
        visitExpr(expression.alternate);
        break;
      default:
        break;
    }
  };

  for (const statement of statements) {
    switch (statement.kind) {
      case "local":
        statement.values.forEach(visitExpr);
        statement.names.forEach((name, index) => {
          const init = statement.values[index] ?? (statement.values.length === 1 ? statement.values[0] : undefined);
          const own = index < statement.values.length ? init : undefined;
          const protectedCall = statement.values.length === 1 && init?.kind === "call" &&
            init.callee.kind === "identifier" && (init.callee.name === "pcall" || init.callee.name === "xpcall");
          const tuple = statement.names.length > 1 && statement.values.length === 1;
          const hint = protectedCall && tuple ? (index === 0 ? "success" : index === 1 ? "result" : undefined)
            : hintFromInit(init) ?? (tuple && index > 0 ? undefined : nameFromInitializer(init, initializerContext));
          const stats = tuple && index === 1 && isGeneratedName(name) && init?.kind === "call" &&
            init.callee.kind === "identifier" && init.callee.name === "makeAccumulator";
          declare(name, "local", { hint: stats ? "stats" : hint,
            functionName: init?.kind === "function-expr",
            tableKind: own?.kind !== "table" ? undefined : own.fields.length === 0 ? "empty"
              : own.fields.every((field) => !field.name && (!field.key || field.list)) ? "list" : "record",
            booleanInit: own?.kind === "literal" && typeof own.value === "boolean",
            emptyTable: index < statement.values.length && init?.kind === "table" && init.fields.length === 0 });
        });
        break;
      case "assign":
        statement.values.forEach(visitExpr);
        statement.targets.forEach((target, index) => {
          if (target.kind === "identifier") {
            const binding = resolve(target.name);
            const value = statement.values[index] ?? statement.values[0];
            if (binding && value?.kind === "function-expr") binding.functionName = true;
            if (binding && !binding.hint) {
              // One call filling several targets: only its first result has the call's role.
              const tuple = statement.targets.length > 1 && statement.values.length === 1;
              const protectedCall = tuple && value?.kind === "call" && value.callee.kind === "identifier" &&
                (value.callee.name === "pcall" || value.callee.name === "xpcall");
              binding.hint = protectedCall ? (index === 0 ? "success" : index === 1 ? "result" : undefined)
                : tuple && index > 0 ? undefined
                : hintFromInit(value) ?? (binding.kind === "local" ? nameFromInitializer(value, initializerContext) : undefined);
            }
            if (binding && value?.kind === "unary" && value.op === "not") {
              binding.assignedNot = true;
            }
          } else if (
            target.kind === "property" &&
            target.object.kind === "identifier" &&
            statement.values[index]?.kind === "identifier"
          ) {
            const exported = resolve(statement.values[index]!.name);
            if (exported && !target.name.startsWith("_")) {
              exported.exportField = target.name;
            }
            note(exported, nameFromFieldKey(target.name), 48);
            const owner = resolve(target.object.name);
            if (owner) owner.uses.fieldWrites += 1;
          } else {
            if (target.kind === "property" && target.object.kind === "identifier") {
              const owner = resolve(target.object.name);
              if (owner) owner.uses.fieldWrites += 1;
            }
            if (target.kind === "index" && target.table.kind === "identifier" && target.key.kind !== "literal") {
              const owner = resolve(target.table.name);
              if (owner) owner.keyedWrites += 1;
            }
            visitExpr(target);
          }
        });
        break;
      case "compound-assign":
        visitExpr(statement.value);
        if (statement.target.kind === "identifier") {
          const binding = resolve(statement.target.name);
          if (binding) {
            if (statement.op === "+") {
              binding.compoundAdds += 1;
              if (statement.value.kind === "literal" && statement.value.value === 1) {
                binding.incrementOnes += 1;
              }
            }
            if (statement.op === "-") {
              binding.compoundSubs += 1;
            }
          }
        } else {
          visitExpr(statement.target);
        }
        break;
      case "function-decl": {
        if (statement.local) {
          declare(statement.name, "local", { functionName: true });
        } else {
          const owner = resolve(statement.name.split(/[.:]/)[0] ?? "");
          if (owner) {
            owner.classTable = true;
            if (!/[.:]/.test(statement.name)) owner.functionName = true;
          }
        }
        if (statement.name.includes(":")) {
          for (const capture of context.captures.get(statement.body) ?? []) {
            const binding = lookup(capture);
            if (binding) context.methodCaptures.add(binding);
          }
        }
        if (declarationTail(statement.name) === "rgb" && statement.params.length === 3) {
          scopes.push(new Map());
          ["r", "g", "b"].forEach((hint, index) => declare(statement.params[index]!, "param", { hint }));
          collect(statement.body.statements, context, scopes, depth + 1, 0, calleeStem(declarationTail(statement.name)));
          scopes.pop();
          break;
        }
        scopes.push(new Map());
        const paramHints = paramHintsFor(statement.name, statement.params);
        statement.params.forEach((param, index) => declare(param, "param", paramHints[index] ?? {}));
        collect(statement.body.statements, context, scopes, depth + 1, 0, calleeStem(declarationTail(statement.name)),
          inMethod || statement.name.includes(":"));
        scopes.pop();
        break;
      }
      case "if":
        visitExpr(statement.test);
        scopes.push(new Map());
        collect(statement.consequent.statements, context, scopes, depth, forNest, functionResultHint);
        scopes.pop();
        for (const branch of statement.branches) {
          visitExpr(branch.test);
          scopes.push(new Map());
          collect(branch.body.statements, context, scopes, depth, forNest, functionResultHint);
          scopes.pop();
        }
        if (statement.alternate) {
          scopes.push(new Map());
          collect(statement.alternate.statements, context, scopes, depth, forNest, functionResultHint);
          scopes.pop();
        }
        break;
      case "while":
        visitExpr(statement.test);
        if (statement.test.kind === "binary" && (statement.test.op === ">" || statement.test.op === ">=") && statement.test.left.kind === "identifier") {
          const binding = resolve(statement.test.left.name);
          if (binding) {
            binding.whileCountdown = true;
          }
        }
        scopes.push(new Map());
        collect(statement.body.statements, context, scopes, depth, forNest, functionResultHint);
        scopes.pop();
        break;
      case "repeat":
        scopes.push(new Map());
        collect(statement.body.statements, context, scopes, depth, forNest, functionResultHint);
        if (statement.test.kind === "binary" && statement.test.left.kind === "identifier") {
          const binding = resolve(statement.test.left.name);
          if (binding) {
            binding.repeatCount = true;
          }
        }
        visitExpr(statement.test);
        scopes.pop();
        break;
      case "numeric-for":
        visitExpr(statement.start);
        visitExpr(statement.stop);
        if (statement.stop.kind === "identifier") {
          const binding = resolve(statement.stop.name);
          if (binding?.kind === "param" && !binding.hint) {
            binding.hint = "limit";
          }
        }
        if (statement.step) {
          visitExpr(statement.step);
        }
        scopes.push(new Map());
        declare(statement.name, "loop", {
          hint: /\d$/.test(statement.name) ? (["i", "j", "k"][forNest] ?? "index") : undefined,
          forNest,
        });
        collect(statement.body.statements, context, scopes, depth, forNest + 1, functionResultHint);
        scopes.pop();
        break;
      case "generic-for": {
        statement.iterators.forEach(visitExpr);
        const ipairs = statement.iterators[0]?.kind === "identifier" && statement.iterators[0].name === "ipairs";
        const source = statement.iterators[0];
        // `for _, v in pairs(xs)` / `ipairs(xs)` / `xs`: the collection names its elements.
        const collection = source?.kind === "call" && source.callee.kind === "identifier" &&
          (source.callee.name === "pairs" || source.callee.name === "ipairs") ? source.args[0] : source;
        if (collection?.kind === "identifier") {
          const iterated = resolve(collection.name);
          if (iterated) {
            iterated.uses.iterated = true;
            if (source?.kind === "call" && source.callee.kind === "identifier" &&
                source.callee.name === "ipairs" && source.args.length === 1 && !source.open && !lookup("ipairs")) {
              if (iterated.kind === "param") note(iterated, "array", 44);
            }
            // Entering the standard unordered two-slot iterator is evidence
            // of keyed traversal, but only while both result slots are used
            // and without stronger array-length or numeric indexing evidence.
            if (source?.kind === "call" && source.callee.kind === "identifier" &&
                source.callee.name === "pairs" && source.args.length === 1 && !source.open && !lookup("pairs") &&
                statement.names.length >= 2 && statement.names[0] !== "_" && statement.names[1] !== "_") {
              iterated.uses.associativeIteration = true;
            }
          }
        }
        const collectionName = nameFromInitializer(collection, initializerContext);
        const element = collectionName ? singular(collectionName) : undefined;
        scopes.push(new Map());
        statement.names.forEach((name, index) => {
          const hint = ipairs ? (index === 0 ? "index" : "value") : undefined;
          const weakHint = index === 1 && element && element !== collectionName ? element : undefined;
          declare(name, "loop", { hint: index === 1 && weakHint && isGeneratedName(name) ? weakHint : hint, ipairs, forNest });
        });
        collect(statement.body.statements, context, scopes, depth, forNest, functionResultHint);
        scopes.pop();
        break;
      }
      case "return":
        statement.values.forEach((value) => {
          visitExpr(value);
          if (value.kind === "identifier") {
            const binding = resolve(value.name);
            if (binding) {
              binding.returned = true;
              // Use the named function's result role only for a table created
              // in this function and returned in one explicit position. Nested
              // closure returns must not rename an outer function's bindings.
              if (statement.values.length === 1 && binding.kind === "local" &&
                  binding.depth === depth && binding.emptyTable && functionResultHint) {
                binding.resultHint = functionResultHint;
              }
            }
          }
        });
        break;
      case "expression-stmt":
        visitExpr(statement.expression);
        break;
      case "do":
        scopes.push(new Map());
        collect(statement.body.statements, context, scopes, depth, forNest, functionResultHint);
        scopes.pop();
        break;
      default:
        break;
    }
  }
}

function hintFromInit(init: Expression | undefined): string | undefined {
  if (!init) {
    return undefined;
  }
  // A literal fallback retains the role of the property being read. For a
  // nullable receiver, require the guard and lookup to name the same binding;
  // competing fields/default expressions provide no single role to prefer.
  if (init.kind === "binary" && init.op === "or" && init.right.kind === "literal") {
    let value = init.left;
    if (value.kind === "binary" && value.op === "and" &&
        value.left.kind === "identifier" && value.right.kind === "property" &&
        value.right.object.kind === "identifier" && value.left.name === value.right.object.name) {
      value = value.right;
    }
    if (value.kind === "property" && isValidIdentifier(value.name)) {
      const name = lowerFirst(value.name);
      if (isValidIdentifier(name)) return name;
    }
  }
  if (init.kind === "call" && init.callee.kind === "identifier") {
    return calleeStem(init.callee.name);
  }
  if (
    init.kind === "if-expr" &&
    init.consequent.kind === "call" &&
    init.consequent.callee.kind === "identifier" &&
    init.consequent.callee.name === "require"
  ) {
    return "OptionalDependency";
  }
  return undefined;
}

function calleeStem(name: string): string | undefined {
  const match = MAKE_STEM.exec(name);
  return match ? lowerFirst(match[1]!) : undefined;
}

function lowerFirst(name: string): string {
  return name.length === 0 ? name : name[0]!.toLowerCase() + name.slice(1);
}

function declarationTail(name: string): string {
  return name.split(/[.:]/).at(-1) ?? name;
}

function allocate(bindings: Binding[]): Map<number, string> {
  const names = new Map<number, string>();
  for (const binding of bindings) {
    const stem = stemOf(binding.name);
    if (binding.functionName || binding.name === "_" || binding.name === "self") {
      names.set(binding.id, binding.name);
      continue;
    }
    if (debugNames.has(binding.name) || debugNames.has(stem)) {
      names.set(binding.id, stem);
      continue;
    }
    const working = workingNames.has(binding.name);
    if (!isGeneratedName(binding.name) && !(binding.kind === "param" && isPlaceholderParam(binding.name))) {
      if (!working) {
        names.set(binding.id, binding.name);
        continue;
      }
      // An inferred working name: number it within its own function. Only
      // chunk-level handles keep the capitals of the instance they name.
      const inferred = binding.kind === "local" && binding.hint !== "self" ? binding.hint : undefined;
      names.set(binding.id, inferred && isValidIdentifier(inferred) ? inferred
        : binding.depth > 0 && binding.kind === "local" ? lowerCamel(stem) : stem);
      continue;
    }
    const hint = pickHint(binding);
    // `self` is reserved for the receiver a method declaration binds implicitly.
    const role = hint === "self" && binding.kind !== "param" ? "object" : hint;
    names.set(binding.id, role && isValidIdentifier(role) ? role : working ? neutralName(binding) : binding.name);
  }
  return names;
}

function stemOf(name: string): string {
  return nameStems.get(name) ?? name;
}

/** The name of a binding nothing is known about. */
function neutralName(binding: Binding): string {
  if (binding.kind === "param") return "p";
  const stem = /^[A-Za-z_]+?(?=\d*$)/.exec(binding.name)?.[0] ?? binding.name;
  if (binding.kind === "loop") return stem;
  // The reconstructor calls every table `config`; its shape says more.
  if (stem === "config" && binding.tableKind === "list") return "list";
  if (stem === "config" && binding.tableKind === "record") return "data";
  if (stem === "config") return "tbl";
  return stem;
}

function pickHint(binding: Binding): string | undefined {
  if (binding.hint) {
    if (binding.depth === 0 && binding.captured && binding.hint === "tween") {
      return "sharedTween";
    }
    return binding.hint;
  }
  // A chunk-level table or function stored under a field is that export.
  if (binding.exportField && isValidIdentifier(binding.exportField) && binding.kind === "local" && binding.depth === 0 &&
      (binding.tableKind !== undefined || binding.classTable)) {
    return binding.exportField === "Config" ? "CONFIG" : binding.exportField;
  }
  if (binding.resultHint) return binding.resultHint;
  if (binding.whileCountdown && binding.compoundSubs > 0) {
    return "descending";
  }
  if (binding.repeatCount && binding.compoundAdds > 0) {
    return "repeatCount";
  }
  if (binding.kind === "local" && binding.depth === 0 && binding.captured && binding.compoundAdds > 0) {
    return "sharedCounter";
  }
  if (binding.kind === "local" && binding.depth === 0 && binding.captured && binding.assignedNot) {
    return "sharedFlag";
  }
  if (binding.kind === "local" && binding.compoundAdds > 0 && binding.returned) {
    if (binding.incrementOnes === binding.compoundAdds && binding.incrementOnes > 0) {
      return "calls";
    }
    return "total";
  }
  if (binding.kind === "param" && binding.captured && binding.compoundAdds > 0) {
    return binding.incrementOnes === binding.compoundAdds ? "calls" : "total";
  }
  if (binding.evidence) return binding.evidence.name;
  const role = nameFromUses(binding.uses);
  // Field reads describe a parameter's shape; a local already has an initializer to speak for it.
  const shape = role === "data" || role === "state" || role === "object" || role === "options" || role === "virtualNode";
  if (role && !(shape && binding.kind !== "param")) {
    return role === "items" && binding.kind === "param" && binding.uses.associativeIteration ? "dictionary" : role;
  }
  if (binding.tableKind === "empty" && binding.keyedWrites > 0) return "map";
  if (binding.kind === "local" && binding.compoundAdds > 0) {
    return binding.incrementOnes === binding.compoundAdds ? "count" : "total";
  }
  if (binding.kind === "local" && binding.booleanInit) return "flag";
  return binding.weakHint;
}

/** Best-effort formals for ordinary functions (not Roblox callbacks). */
function paramHintsFor(name: string, params: string[]): Array<Partial<Binding> | undefined> {
  const strong = (...hints: Array<string | undefined>): Array<Partial<Binding> | undefined> =>
    hints.map((hint) => (hint ? { hint } : undefined));
  const tail = declarationTail(name);
  if (tail === "new" && params.length === 1) {
    return strong("initial");
  }
  if ((tail === "add" || tail === "multiply") && params.length >= 1) {
    return strong(...params.map((_, index) => (index === 0 ? "amount" : undefined)));
  }
  if (tail === "factorial" && params.length === 1) {
    return strong("n");
  }
  if (tail === "classify" && params.length === 1) {
    return strong("score");
  }
  if (tail === "sideEffect" && params.length === 1) {
    return strong("tag");
  }
  if (tail === "makeCallable" && params.length === 1) {
    return strong("callback");
  }
  if (tail === "makeAccumulator" && params.length === 1) {
    return strong("start");
  }
  if (params.length === 2 && params.every((param) => isPlaceholderParam(param)) && /string|format/i.test(tail)) {
    return strong("name", "id");
  }
  // Conventions, used only when no use of the parameter says more.
  const setter = /^[sS]et([A-Z]\w*)$/.exec(tail);
  if (setter && params.length === 1 && isPlaceholderParam(params[0]!)) {
    return [{ weakHint: lowerCamel(setter[1]!) }];
  }
  if (params.length === 3 && params.every((param) => isPlaceholderParam(param))) {
    return [{ weakHint: "a" }, { weakHint: "b" }, { weakHint: "c" }];
  }
  return [];
}

function isPlaceholderParam(name: string): boolean {
  return /^(value|index|count|options|arg)\d*$/.test(name);
}

function paramLooksLikeSelf(fn: { body: Block }, name: string): boolean {
  const visit = (expression: Expression): boolean => {
    if (expression.kind === "property" && expression.object.kind === "identifier" && expression.object.name === name) {
      return true;
    }
    if (expression.kind === "method-call" && expression.object.kind === "identifier" && expression.object.name === name) {
      return true;
    }
    if (expression.kind === "call") {
      return visit(expression.callee) || expression.args.some(visit);
    }
    if (expression.kind === "method-call") {
      return visit(expression.object) || expression.args.some(visit);
    }
    if (expression.kind === "property") {
      return visit(expression.object);
    }
    return false;
  };
  const visitStmt = (statement: Statement): boolean => {
    if (statement.kind === "compound-assign") {
      return visit(statement.target) || visit(statement.value);
    }
    if (statement.kind === "return") {
      return statement.values.some(visit);
    }
    if (statement.kind === "assign") {
      return statement.targets.some(visit) || statement.values.some(visit);
    }
    return false;
  };
  return fn.body.statements.some(visitStmt);
}

interface ApplyState {
  next: number;
  globals: Set<string>;
  reservedNames: Set<string>;
  captures: Map<Block, Set<string>>;
  allocators: NameAllocator[];
}

// An unchanged binding already has the correct lexical identity. Renaming it
// must not capture a free identifier, including a numbered allocator fallback.
function takeSafeName(preferred: string, old: string, state: ApplyState): string {
  // Reject a suggestion without consuming it: an explicit declaration later
  // in this scope must still be able to claim its original name.
  return currentAllocator(state).take(preferred, name => name === old ||
    (!state.globals.has(name) && !state.reservedNames.has(name)));
}

function currentAllocator(state: ApplyState): NameAllocator {
  return state.allocators[state.allocators.length - 1]!;
}

function resolveName(name: string, names: Map<number, string>, scopes: Array<Map<string, number>>): string {
  for (let i = scopes.length - 1; i >= 0; i--) {
    const id = scopes[i]!.get(name);
    if (id !== undefined) return names.get(id) ?? name;
  }
  return name;
}

function enterFunction(body: Block, names: Map<number, string>, scopes: Array<Map<string, number>>, state: ApplyState, method = false): void {
  const reserved = new Set<string>();
  for (const capture of state.captures.get(body) ?? []) {
    reserved.add(resolveName(capture, names, scopes));
  }
  const scope = new Map<string, number>();
  if (method) {
    reserved.add("self");
    // A method introduces its own fixed receiver without an explicit parameter.
    scope.set("self", -1);
  }
  scopes.push(scope);
  state.allocators.push(new NameAllocator(reserved));
}

function applyBlock(body: Block, names: Map<number, string>, scopes: Array<Map<string, number>>, state: ApplyState): Block {
  return { kind: "block", statements: body.statements.map((statement) => applyStmt(statement, names, scopes, state)) };
}

function applyStmt(statement: Statement, names: Map<number, string>, scopes: Array<Map<string, number>>, state: ApplyState): Statement {
  const resolve = (name: string): string => resolveName(name, names, scopes);
  const bind = (old: string): string => {
    const id = state.next++;
    scopes[scopes.length - 1]!.set(old, id);
    const preferred = names.get(id) ?? old;
    const final = takeSafeName(preferred, old, state);
    names.set(id, final);
    return final;
  };
  const expr = (expression: Expression): Expression => applyExpr(expression, names, scopes, state);

  switch (statement.kind) {
    case "local":
      return { ...statement, values: statement.values.map(expr), names: statement.names.map(bind) };
    case "assign":
      return { ...statement, values: statement.values.map(expr), targets: statement.targets.map(expr) };
    case "compound-assign":
      return { ...statement, value: expr(statement.value), target: expr(statement.target) };
    case "function-decl": {
      const name = statement.local ? bind(statement.name) : renameDecl(statement.name, resolve);
      enterFunction(statement.body, names, scopes, state, statement.name.includes(":"));
      const params = statement.params.map(bind);
      const body = applyBlock(statement.body, names, scopes, state);
      state.allocators.pop();
      scopes.pop();
      return { ...statement, name, params, body };
    }
    case "if":
      return {
        ...statement,
        test: expr(statement.test),
        consequent: push(statement.consequent, names, scopes, state),
        branches: statement.branches.map((branch) => ({ test: expr(branch.test), body: push(branch.body, names, scopes, state) })),
        alternate: statement.alternate ? push(statement.alternate, names, scopes, state) : undefined,
      };
    case "while":
      return { ...statement, test: expr(statement.test), body: push(statement.body, names, scopes, state) };
    case "repeat": {
      scopes.push(new Map());
      const body = applyBlock(statement.body, names, scopes, state);
      const test = expr(statement.test);
      scopes.pop();
      return { ...statement, body, test };
    }
    case "numeric-for": {
      const start = expr(statement.start);
      const stop = expr(statement.stop);
      const step = statement.step ? expr(statement.step) : undefined;
      scopes.push(new Map());
      const loopName = bind(statement.name);
      const body = applyBlock(statement.body, names, scopes, state);
      scopes.pop();
      return { ...statement, name: loopName, start, stop, step, body };
    }
    case "generic-for": {
      const iterators = statement.iterators.map(expr);
      scopes.push(new Map());
      const loopNames = statement.names.map(bind);
      const body = applyBlock(statement.body, names, scopes, state);
      scopes.pop();
      return { ...statement, names: loopNames, iterators, body };
    }
    case "return":
      return { ...statement, values: statement.values.map(expr) };
    case "expression-stmt":
      return { ...statement, expression: expr(statement.expression) };
    case "do":
      return { ...statement, body: push(statement.body, names, scopes, state) };
    default:
      return statement;
  }
}

function push(body: Block, names: Map<number, string>, scopes: Array<Map<string, number>>, state: ApplyState): Block {
  scopes.push(new Map());
  const next = applyBlock(body, names, scopes, state);
  scopes.pop();
  return next;
}

function renameDecl(name: string, resolve: (name: string) => string): string {
  // Only the root is a binding; the remaining path is a public table key.
  return name.replace(/^[^.:]+/, resolve);
}

function applyExpr(expression: Expression, names: Map<number, string>, scopes: Array<Map<string, number>>, state: ApplyState): Expression {
  switch (expression.kind) {
    case "identifier":
      return { ...expression, name: resolveName(expression.name, names, scopes) };
    case "unary":
      return { ...expression, argument: applyExpr(expression.argument, names, scopes, state) };
    case "binary":
      return {
        ...expression,
        left: applyExpr(expression.left, names, scopes, state),
        right: applyExpr(expression.right, names, scopes, state),
      };
    case "call":
      return {
        ...expression,
        callee: applyExpr(expression.callee, names, scopes, state),
        args: expression.args.map((arg) => applyExpr(arg, names, scopes, state)),
      };
    case "method-call":
      return {
        ...expression,
        object: applyExpr(expression.object, names, scopes, state),
        args: expression.args.map((arg) => applyExpr(arg, names, scopes, state)),
      };
    case "index":
      return {
        ...expression,
        table: applyExpr(expression.table, names, scopes, state),
        key: applyExpr(expression.key, names, scopes, state),
      };
    case "property":
      return { ...expression, object: applyExpr(expression.object, names, scopes, state) };
    case "table":
      return {
        ...expression,
        fields: expression.fields.map((field) => ({
          ...field,
          key: field.key ? applyExpr(field.key, names, scopes, state) : undefined,
          value: applyExpr(field.value, names, scopes, state),
        })),
      };
    case "function-expr": {
      enterFunction(expression.body, names, scopes, state);
      const params = expression.params.map((param) => {
        const id = state.next++;
        scopes[scopes.length - 1]!.set(param, id);
        const preferred = names.get(id) ?? param;
        const final = takeSafeName(preferred, param, state);
        names.set(id, final);
        return final;
      });
      const body = applyBlock(expression.body, names, scopes, state);
      state.allocators.pop();
      scopes.pop();
      return { ...expression, params, body };
    }
    case "paren":
      return { ...expression, expression: applyExpr(expression.expression, names, scopes, state) };
    case "if-expr":
      return {
        ...expression,
        test: applyExpr(expression.test, names, scopes, state),
        consequent: applyExpr(expression.consequent, names, scopes, state),
        branches: expression.branches.map((branch) => ({
          test: applyExpr(branch.test, names, scopes, state),
          value: applyExpr(branch.value, names, scopes, state),
        })),
        alternate: applyExpr(expression.alternate, names, scopes, state),
      };
    case "interp":
      return {
        ...expression,
        parts: expression.parts.map((part) =>
          part.kind === "expr" && typeof part.value !== "string"
            ? { kind: "expr" as const, value: applyExpr(part.value, names, scopes, state) }
            : part,
        ),
      };
    default:
      return expression;
  }
}
