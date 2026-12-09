import { describe, expect, it } from "vitest";
import { block, type Statement } from "../src/ast/Ast.js";
import { exceedsGuardedNumericBudget, GUARDED_NUMERIC_NODE_LIMIT } from "../src/reconstruct/GuardedNumericBudget.js";

describe("guarded numeric budget", () => {
  const leaf: Statement = {kind: "return", values: [{kind:"literal", value:1}]};

  it("counts printed occurrences and nested bodies, not distinct references", () => {
    const scope = block([{kind:"do",body:block([leaf,leaf])}]);
    expect(exceedsGuardedNumericBudget([scope],7)).toBe(false);
    expect(exceedsGuardedNumericBudget([scope],6)).toBe(true);
  });

  it("combines all protected bodies against the single production cutoff", () => {
    const large = block(Array<Statement>(GUARDED_NUMERIC_NODE_LIMIT / 4).fill(leaf));
    expect(exceedsGuardedNumericBudget([large])).toBe(false);
    expect(exceedsGuardedNumericBudget([large,large])).toBe(true);
    expect(exceedsGuardedNumericBudget([])).toBe(false);
  });
});
