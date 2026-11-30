import { expect, it } from "vitest";
import { reconstructFunction } from "../src/reconstruct/Reconstructor.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";

it.each([false, true])("keeps caller ownership of a lexical join (effectful: %s)", effectful => {
  const {module} = decode(proto({numParams:3, maxStackSize:6, instructions:[
    ad(Opcode.JUMPIF, 0, 3),          // 0 -> 4 or 1
    abc(Opcode.MOVE, 3, 1, 0), abc(Opcode.CALL, 3, 1, 1),
    ad(Opcode.JUMP, 0, 3),            // 3 -> original join at 7
    abc(Opcode.MOVE, 3, 2, 0), abc(Opcode.CALL, 3, 1, 1),
    ad(Opcode.JUMP, 0, 0),            // 6 -> original join
    effectful ? abc(Opcode.MOVE, 3, 1, 0) : ad(Opcode.JUMP, 0, 2),
    abc(Opcode.CALL, 3, 1, 1),        // 8 reachable only in the effectful case
    ad(Opcode.JUMP, 0, 0),
    abc(Opcode.RETURN, 0, 2, 0),       // 10 observed lexical continuation
  ]}));
  const original = module.prototypes[module.mainProtoId]!;
  const result = reconstructFunction(module, original);
  const statements = result.body.statements;
  expect(statements.filter(s => s.kind === "if")).toHaveLength(1);
  expect(statements.at(-1)).toMatchObject({kind: "return", values: [{kind:"identifier"}]});
  expect(statements.filter(s => s.kind === "expression-stmt")).toHaveLength(effectful ? 1 : 0);
});
