import { expect, it } from "vitest";
import type { FunctionExpression, GenericForStatement } from "../src/ast/Ast.ts";
import { decompile } from "../src/decompile.ts";
import { abc, ad, compile, Opcode, proto } from "./helpers.ts";

// Iterator r6 holds the incoming table until the loop stops. The normal
// and early exits then both put the numeric result into the same VM slot.
const child = proto({
  maxStackSize: 11,
  numParams: 2,
  instructions: [
    ad(Opcode.LOADN, 4, 0), ad(Opcode.JUMPIFNOT, 0, 16),
    abc(Opcode.MOVE, 6, 1, 0), abc(Opcode.LOADNIL, 7, 0, 0), abc(Opcode.LOADNIL, 8, 0, 0),
    ad(Opcode.FORGPREP, 6, 7),
    ad(Opcode.LOADN, 5, 2), ad(Opcode.JUMPIFNOTLT, 5, 5), 10,
    abc(Opcode.MOVE, 4, 10, 0), ad(Opcode.LOADN, 7, 10), abc(Opcode.MUL, 6, 4, 7),
    ad(Opcode.JUMP, 0, 8),
    ad(Opcode.FORGLOOP, 6, -8), 2,
    ad(Opcode.LOADN, 7, 10), abc(Opcode.MUL, 6, 4, 7), ad(Opcode.JUMP, 0, 3),
    ad(Opcode.LOADN, 6, 1), abc(Opcode.MINUS, 4, 6, 0), ad(Opcode.JUMP, 0, -11),
    abc(Opcode.RETURN, 6, 2, 0),
  ],
});

function nodes<T>(node: unknown, kind: string): T[] {
  if (!node || typeof node !== "object") return [];
  return [...((node as {kind?: string}).kind === kind ? [node as T] : []),
    ...Object.values(node).flatMap(value => nodes<T>(value, kind))];
}

it("reads the initialized iterator before its slot is rebound for the exit phi", () => {
  const result = decompile(compile(proto({
    maxStackSize: 1, children: [child],
    instructions: [ad(Opcode.NEWCLOSURE, 0, 0), abc(Opcode.RETURN, 0, 2, 0)],
  })));
  if (!result.ok) throw new Error(result.error);
  const fn = nodes<FunctionExpression>(result.ast, "function-expr")[0]!;
  const loops = nodes<GenericForStatement>(fn, "generic-for");
  expect(loops).toHaveLength(1);
  expect(loops[0]!.iterators).toEqual([{ kind: "identifier", name: fn.params[1] }]);
});
