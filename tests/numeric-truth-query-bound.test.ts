import { expect, it } from "vitest";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";

it.each([true, false])("keeps later numeric proofs independent of a rejected query (%s)", bothNumeric => {
  const input = proto({ numParams: 2, maxStackSize: 7, instructions: [
    ...Array.from({ length: 4100 }, () => abc(Opcode.NOP, 0)),
    abc(Opcode.MOVE, 2, 1),                    // unknown argument
    ad(Opcode.JUMPIFNOT, 2, 2),               // 1 -> 4
    ad(Opcode.LOADN, 6, 7),
    ad(Opcode.JUMP, 0, 1),                     // 3 -> 5
    ad(Opcode.LOADN, 6, 8),
    ad(Opcode.JUMPIF, 0, 2),                  // 5 -> 8
    ad(Opcode.LOADN, 3, 10),
    ad(Opcode.JUMP, 0, 1),                     // 7 -> 9
    bothNumeric ? ad(Opcode.LOADN, 3, 20) : abc(Opcode.LOADB, 3, 0),
    abc(Opcode.MOVE, 4, 3),
    ad(Opcode.JUMPIFNOT, 4, 1),               // 10 -> 12
    abc(Opcode.RETURN, 6, 2),
    ad(Opcode.LOADN, 5, 99),
    abc(Opcode.RETURN, 5, 2),
    ad(Opcode.JUMPBACK, 0, -10),              // unreachable poll in the original layout
  ] });
  const original = decode(input).module;
  const result = normalizeControlFlow(original).prototypes[original.mainProtoId]!;
  expect(result.instructions.some(i => i.opcode === Opcode.JUMPIFNOT && i.a === 2)).toBe(true);
  expect(result.instructions.some(i => i.opcode === Opcode.LOADN && i.d === 99)).toBe(!bothNumeric);
});
