import { expect, it } from "vitest";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";

const normalize = (instructions: number[], maxStackSize: number) =>
  normalizeControlFlow(decode(proto({instructions, maxStackSize, numParams: 3})).module).prototypes[0]!.instructions;

it("keeps a register at bit 31 live across both incoming edges", () => {
  const code = [ad(Opcode.LOADN, 30, 90), ad(Opcode.LOADN, 31, 17),
    ad(Opcode.JUMPIFNOT, 0, 1), ad(Opcode.LOADN, 31, 23), abc(Opcode.RETURN, 31, 2)];
  const narrow = normalize(code, 32);
  expect(narrow).toEqual(normalize(code, 33));
  expect(narrow.filter(insn => insn.opcode === Opcode.LOADN).map(insn => [insn.a, insn.d]))
    .toEqual([[31, 17], [31, 23]]);
});

it.each([true, false])("keeps the open-result range precise at the mask boundary (%s)", bothOpen => {
  const code = [ad(Opcode.LOADN, 31, 71), ad(Opcode.JUMPIFNOT, 0, 3),
    abc(Opcode.MOVE, 3, 1), abc(Opcode.CALL, 3, 1, 0), ad(Opcode.JUMP, 0, 2),
    abc(Opcode.MOVE, 3, 2), abc(Opcode.CALL, 3, 1, bothOpen ? 0 : 2), abc(Opcode.RETURN, 3, 0)];
  const narrow = normalize(code, 32);
  expect(narrow).toEqual(normalize(code, 33));
  expect(narrow.some(insn => insn.opcode === Opcode.LOADN && insn.a === 31)).toBe(!bothOpen);
});
