import { analyzeBindings, type LexicalBinding } from "../analysis/Bindings.js";
import type { Chunk, CompoundOperator, Expression } from "./Ast.js";
import { rewriteBlocks } from "./AstWalk.js";

const compoundOps = new Set<string>(["+", "-", "*", "/", "//", "%", "^", ".."]);

/** With lexical (noncaptured) receiver/key snapshots the two textual lvalues
 * read the same local cells, even if the lookup, arithmetic or RHS calls out.
 * An expression or captured/global binding is not such a snapshot: collapsing
 * those lvalues can remove a read or use a receiver/key from the wrong epoch.
 */
export function recoverIndexedCompoundAssignments(ast: Chunk): Chunk {
  const reads = new Map<Expression, LexicalBinding | null>();
  const {bindings} = analyzeBindings(ast.body);
  for (const b of bindings) for (const r of b.reads)
    reads.set(r.node, reads.has(r.node) && reads.get(r.node) !== b ? null : b);
  const samePrivate = (a: Expression, b: Expression): boolean => {
    const x = reads.get(a);
    return a.kind === "identifier" && b.kind === "identifier" && !!x &&
      !x.captured && reads.get(b) === x;
  };
  const staticKey = (a: Expression, b: Expression): boolean =>
    a.kind === "literal" && b.kind === "literal" &&
    (typeof a.value === "number" || typeof a.value === "string") && Object.is(a.value, b.value);
  const body = rewriteBlocks(ast.body, block => {
    let changed = false;
    const statements = block.statements.map(s => {
      const target = s.kind === "assign" && s.targets.length === 1 ? s.targets[0] : undefined;
      const value = s.kind === "assign" && s.values.length === 1 ? s.values[0] : undefined;
      if (target?.kind !== "index" || value?.kind !== "binary" || !compoundOps.has(value.op) ||
          value.left.kind !== "index" || !samePrivate(target.table, value.left.table) ||
          !(staticKey(target.key, value.left.key) || samePrivate(target.key, value.left.key))) return s;
      changed = true;
      return {kind:"compound-assign" as const, target, op:value.op as CompoundOperator, value:value.right};
    });
    return changed ? {...block, statements} : block;
  });
  return body === ast.body ? ast : {...ast, body};
}
