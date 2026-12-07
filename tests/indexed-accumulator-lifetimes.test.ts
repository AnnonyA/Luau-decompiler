import { expect, it } from "vitest";
import { block, chunk, ident, lit, type Statement } from "../src/ast/Ast.js";
import { inferHumanNames } from "../src/reconstruct/NameInference.js";

const declaration = (i: number): Statement => ({ kind: "local", names: [`result${i}`], values: [lit(0)] });
const observe = (...indices: number[]): Statement => ({ kind: "expression-stmt", expression: {
  kind: "call", callee: ident("observe"), args: indices.map(i => ident(`result${i}`)), open: false,
} });

it("shares eight accumulators whose uses finish before the next declaration", () => {
  const stmts = Array.from({ length: 8 }, (_, i) => [declaration(i + 1), observe(i + 1)]).flat();
  const body = inferHumanNames(chunk(stmts), { foldSingleUseTemps: false }).body;
  expect(body.statements.filter(s => s.kind === "local")).toHaveLength(1);
  expect(body.statements.filter(s => s.kind === "assign")).toHaveLength(7);
  expect(body.statements.filter(s => s.kind === "expression-stmt")).toHaveLength(8);
});

it("keeps two cells live when an inner branch reads both after the second declaration", () => {
  const readBoth: Statement = { kind: "if", test: ident("enabled"), consequent: block([observe(1, 2)]), branches: [] };
  const later = Array.from({ length: 6 }, (_, i) => [declaration(i + 3), observe(i + 3)]).flat();
  const body = inferHumanNames(chunk([declaration(1), declaration(2), readBoth, ...later]),
    { foldSingleUseTemps: false }).body;
  const branch = body.statements.find(s => s.kind === "if");
  const read = branch?.consequent.statements[0];
  if (read?.kind !== "expression-stmt" || read.expression.kind !== "call") throw Error("missing observation");
  const [a, b] = read.expression.args;
  expect(a?.kind).toBe("identifier");
  expect(b?.kind).toBe("identifier");
  expect(a).not.toEqual(b);
});
