import type { Block } from "../ast/Ast.js";

export const GUARDED_NUMERIC_NODE_LIMIT = 1 << 17;

// Count each printed occurrence (including nested bodies), even when two
// positions share an AST object. Bodies from discarded reconstruction paths
// are removed by the normal function checkpoints before this runs.
export function exceedsGuardedNumericBudget(bodies: readonly Block[], limit = GUARDED_NUMERIC_NODE_LIMIT): boolean {
  const work: unknown[] = [...bodies];
  while (work.length) {
    const value = work.pop();
    if (!value || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      for (const element of value) work.push(element);
      continue;
    }
    if ("kind" in value && typeof value.kind === "string" && --limit < 0) return true;
    for (const child of Object.values(value)) if (child && typeof child === "object") work.push(child);
  }
  return false;
}
