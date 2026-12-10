import { expect, it } from "vitest";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";

it.each([true, false])("keeps a late incoming value at a wide fact join (agrees: %s)", agrees => {
  // The shorter arm reaches the join before the longer arm, so its facts
  // first propagate past the register copy and then have to be merged again.
  const prefix = Array.from({ length: 26 }, (_, i) => ad(Opcode.LOADN, i + 1, i + 1));
  const instructions = [
    ...prefix,
    ad(Opcode.JUMPIF, 0, 2),
    abc(Opcode.LOADB, 27, 1, 0), ad(Opcode.JUMP, 0, 5),
    abc(Opcode.MOVE, 28, 1, 0), abc(Opcode.MOVE, 28, 2, 0), abc(Opcode.MOVE, 28, 3, 0),
    abc(Opcode.LOADB, 27, agrees ? 1 : 0, 0), ad(Opcode.JUMP, 0, 0),
    abc(Opcode.MOVE, 28, 27, 0), ad(Opcode.JUMPIFNOT, 28, 2),
    ad(Opcode.LOADN, 29, 11), abc(Opcode.RETURN, 29, 2, 0),
    ad(Opcode.LOADN, 29, 22), abc(Opcode.RETURN, 29, 2, 0),
  ];
  const { module } = decode(proto({ maxStackSize: 30, numParams: 1, isVararg: false, instructions }));
  const normalized = normalizeControlFlow(module).prototypes[module.mainProtoId]!.instructions;
  expect(normalized.some(op => op.originalPc === 35 && op.opcode === Opcode.JUMPIFNOT)).toBe(!agrees);
  expect(normalized.some(op => op.opcode === Opcode.LOADN && op.a === 29 && op.d === 11)).toBe(true);
  expect(normalized.some(op => op.opcode === Opcode.LOADN && op.a === 29 && op.d === 22)).toBe(!agrees);
});
