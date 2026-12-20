import { expect, it } from "vitest";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { computePostDominators } from "../src/cfg/Dominators.ts";
import { lowerOverlappingDag } from "../src/reconstruct/AcyclicDispatch.ts";
import { NameAllocator } from "../src/reconstruct/Naming.ts";
import type { Expression, Statement } from "../src/ast/Ast.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";

function corridor(length: number, overlap: boolean, open = false) {
  const words = [ad(Opcode.LOADN, 2, -1)];
  for (let i = 0; i < length; i++) {
    // A(i) writes the result then chooses A(i+1) or B(i).
    words.push(ad(Opcode.LOADN, 2, i), ad(Opcode.JUMPIF, 0, 1));
    // B(i) can bypass A(i+1); it still merges into the same corridor.
    words.push(ad(Opcode.JUMPIF, 1, overlap && i + 1 < length ? 3 : 0));
  }
  words.push(abc(Opcode.RETURN, 2, open ? 0 : 2, 0));
  const { module } = decode(proto({numParams: 2, maxStackSize: 3, instructions: words}));
  const cfg = buildControlFlowGraph(module.prototypes[0]!);
  const statements = lowerOverlappingDag(cfg, computePostDominators(cfg), ["a", "b"], new NameAllocator(["a", "b"]));
  return {statements, blocks: cfg.blocks.length};
}

// Independent execution of the tiny instruction subset used by this
// fixture: unwrap the chosen branch and return its final register value.
function execute(statements: Statement[], a: boolean, b: boolean): unknown {
  const locals = new Map<string, unknown>([["a", a], ["b", b]]);
  const expression = (e: Expression): unknown => {
    if (e.kind === "identifier") return locals.get(e.name);
    if (e.kind === "literal") return e.value;
    if (e.kind === "binary" && e.op === "==") return expression(e.left) === expression(e.right);
    throw new Error(`unexpected expression ${e.kind}`);
  };
  const run = (list: Statement[]): {value: unknown} | undefined => {
    for (const statement of list) {
      if (statement.kind === "return") return {value: expression(statement.values[0]!)};
      if (statement.kind === "local") {
        statement.names.forEach((name, i) => locals.set(name, statement.values[i] ? expression(statement.values[i]!) : null));
      } else if (statement.kind === "assign") {
        const target = statement.targets[0]!;
        if (target.kind !== "identifier") throw new Error("expected lexical register");
        locals.set(target.name, expression(statement.values[0]!));
      } else if (statement.kind === "if") {
        const next = expression(statement.test) ? statement.consequent : statement.alternate;
        const result = next && run(next.statements);
        if (result) return result;
      } else throw new Error(`unexpected statement ${statement.kind}`);
    }
  };
  return run(statements)?.value;
}

it("lowers a heavily shared DAG once and preserves all four branch combinations", () => {
  const {statements, blocks} = corridor(20, true);
  expect(statements).toBeDefined();
  expect(statements!.filter(s => s.kind === "if")).toHaveLength(blocks);
  for (const a of [false, true]) for (const b of [false, true]) {
    expect(execute(statements!, a, b)).toBe(!a && b ? 18 : 19);
  }
});

it("leaves structured diamonds and unsupported open packs to existing recovery", () => {
  expect(corridor(20, false).statements).toBeUndefined();
  expect(corridor(20, true, true).statements).toBeUndefined();
});
