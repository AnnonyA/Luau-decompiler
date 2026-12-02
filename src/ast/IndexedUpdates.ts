import { analyzeBindings, type LexicalBinding } from "../analysis/Bindings.js";
import type { Chunk, CompoundOperator, Expression, Statement } from "./Ast.js";
import { rewriteBlocks } from "./AstWalk.js";

const operators: ReadonlySet<string> = new Set<CompoundOperator>(["+", "-", "*", "/", "//", "%", "^", ".."]);

function indexedUpdate(statement: Statement) {
  if (statement.kind !== "assign" || statement.targets.length !== 1 || statement.values.length !== 1) return;
  const target = statement.targets[0], value = statement.values[0];
  if (target?.kind !== "index" || value?.kind !== "binary" || !operators.has(value.op) || value.left.kind !== "index") return;
  return { target, value, read: value.left };
}

/** An expanded indexed store and a compound store can evaluate base/key a
 * different number of times. Fold only when their operands are lexical cells
 * that cannot change during the get/metamethod/RHS, or equal scalar literals.
 * An immediately preceding compiler scratch base can then be absorbed to
 * recover the single evaluation of a chain such as object.items[key] ^= 2. */
export function recoverIndexedUpdates(ast: Chunk): Chunk {
  let owners: Map<Expression, LexicalBinding | null> | undefined;
  const ownership = () => {
    if (owners) return owners;
    owners = new Map();
    const { bindings, globals } = analyzeBindings(ast.body);
    for (const binding of bindings) for (const { node } of binding.reads) {
      // Be conservative when a shared node might also resolve to a global.
      if (globals.has(node.name) || (owners.has(node) && owners.get(node) !== binding)) owners.set(node, null);
      else owners.set(node, binding);
    }
    return owners;
  };
  const sameStableOperand = (a: Expression, b: Expression): boolean => {
    if (a.kind === "literal" && b.kind === "literal") {
      return (typeof a.value === "number" || typeof a.value === "boolean" || typeof a.value === "string") &&
        Object.is(a.value, b.value);
    }
    if (a.kind !== "identifier" || b.kind !== "identifier" || a.name !== b.name) return false;
    const binding = ownership().get(a);
    return !!binding && binding === ownership().get(b) && (!binding.captured || binding.writes.length === 0);
  };
  const body = rewriteBlocks(ast.body, block => {
    const statements: Statement[] = [];
    let changed = false;
    for (const s of block.statements) {
      const match = indexedUpdate(s);
      if (!match || !sameStableOperand(match.target.table, match.read.table) ||
          !sameStableOperand(match.target.key, match.read.key)) {
        statements.push(s);
        continue;
      }
      const { target, value, read } = match;
      const base = ownership().get(target.table);
      const previous = statements.at(-1);
      // Keep source declarations and any initialization at a different point.
      // Restrict absorbed expressions to a single table/property read; no
      // function literal or multi-result call is moved into lvalue context.
      const initializer = previous?.kind === "local" ? previous.values[0] : undefined;
      const absorb = previous?.kind === "local" && base?.declaration === previous &&
        previous.names.length === 1 && previous.values.length === 1 &&
        previous.definition && previous.definition.debugName === undefined && !previous.debugDeclaration &&
        !base.captured && base.writes.length === 0 && base.reads.length === 2 &&
        base.reads.some(ref => ref.node === target.table) && base.reads.some(ref => ref.node === read.table) &&
        (initializer?.kind === "property" || initializer?.kind === "index");
      if (absorb) statements.pop();
      statements.push({ kind: "compound-assign", target: absorb ? { ...target, table: initializer } : target,
        op: value.op as CompoundOperator, value: value.right });
      changed = true;
    }
    return changed ? { ...block, statements } : block;
  });
  return body === ast.body ? ast : { ...ast, body };
}
