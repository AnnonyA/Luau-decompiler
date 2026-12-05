import { analyzeBindings } from "../analysis/Bindings.js";
import type { Chunk, Expression, Statement } from "./Ast.js";
import { forEachChildExpression, rewriteBlocks } from "./AstWalk.js";

/**
 * A synthetic empty local may be followed immediately by its first store.
 * Turn the pair back into a declaration without moving an evaluation across
 * another statement. The initializer runs outside the new bindings, so even a
 * reference from inside a delayed closure is a reason to keep the two steps.
 */
export function recoverAdjacentLocalInitializers(ast: Chunk): Chunk {
  const captured = new Set(analyzeBindings(ast.body).bindings
    .filter((binding) => binding.captured).map((binding) => binding.declaration));
  const body = rewriteBlocks(ast.body, (block) => {
    const statements: Statement[] = [];
    for (let i = 0; i < block.statements.length; i++) {
      const decl = block.statements[i]!;
      const store = block.statements[i + 1];
      if (decl.kind !== "local" || decl.values.length !== 0 || captured.has(decl) || decl.debugDeclaration ||
          decl.syntheticLoopTail || decl.syntheticValueSnapshot || decl.preserveEvaluationOrder ||
          !decl.names.length || store?.kind !== "assign" || store.values.length === 0 ||
          decl.names.length !== store.targets.length ||
          !store.targets.every((target, index) => target.kind === "identifier" && target.name === decl.names[index])) {
        statements.push(decl);
        continue;
      }
      const names = new Set(decl.names);
      if (names.size !== decl.names.length || names.has("_")) {
        statements.push(decl);
        continue;
      }
      let usesNewScope = false;
      const visit = (value: Expression): void => {
        // A function literal might capture the new scope or gain a different
        // debug name when it moves into a local initializer.
        // Keep constructor materialization separate, as it can represent a
        // specifically retained forward owner for later field initialization.
        if (value.kind === "function-expr" || value.kind === "table" || (value.kind === "identifier" && names.has(value.name))) {
          usesNewScope = true;
        } else if (!usesNewScope) {
          forEachChildExpression(value, visit);
        }
      };
      store.values.forEach(visit);
      if (usesNewScope) {
        statements.push(decl);
        continue;
      }
      // Identical target count and RHS list keep fixed and open arity, including
      // truncation or nil padding. Later reads/writes still see the same local.
      statements.push({ ...decl, values: store.values });
      i++;
    }
    return statements.length === block.statements.length ? block : { ...block, statements };
  });
  return body === ast.body ? ast : { ...ast, body };
}
