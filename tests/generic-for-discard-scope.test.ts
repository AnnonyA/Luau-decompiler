import { expect, it } from "vitest";
import { analyzeBindings } from "../src/analysis/Bindings.ts";
import { decompile } from "../src/decompile.ts";
import { abc, ad, compile, Opcode, proto, ret, strings } from "./helpers.ts";

it.each(["_", "visit"])("keeps the global %s outside the discard binding", name => {
  const bytes = compile(proto({
    constants: strings("entries", name),
    instructions: [
      abc(Opcode.GETGLOBAL, 0), 0,
      abc(Opcode.LOADNIL, 1), abc(Opcode.LOADNIL, 2),
      ad(Opcode.FORGPREP, 0, 4),
      abc(Opcode.GETGLOBAL, 5), 1,
      abc(Opcode.MOVE, 6, 4), abc(Opcode.CALL, 5, 2, 1),
      ad(Opcode.FORGLOOP, 0, -5), 2,
      ret(),
    ],
  }));
  const result = decompile(bytes);
  if (!result.ok) throw Error(result.error);
  const loop = result.ast.body.statements.find(statement => statement.kind === "generic-for");
  expect(loop?.names[0] === "_").toBe(name !== "_");
  expect(analyzeBindings(result.ast.body).globals.has(name)).toBe(true);
});
