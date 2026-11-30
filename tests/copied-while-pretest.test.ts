import { expect, it } from "vitest";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";

const fixture = (initialTest: Opcode, debug: boolean) => proto({
  maxStackSize: 3,
  numParams: 1,
  constants: [{ kind: "number", value: 1 }],
  locals: debug ? [{ name: "count", register: 2, startPc: 1, endPc: 12 }] : [],
  instructions: [
    ad(Opcode.LOADN, 2, 0),
    ad(Opcode.JUMP, 0, 7),     // enter the copied test
    abc(Opcode.MOVE, 1, 0, 0), // canonical loop header
    ad(Opcode.JUMPIFNOT, 1, 4),
    abc(Opcode.ADDK, 2, 2, 0),
    abc(Opcode.NOT, 0, 0, 0),
    ad(Opcode.JUMPBACK, 0, -5),
    abc(Opcode.NOP, 0, 0, 0),
    abc(Opcode.RETURN, 2, 2, 0),
    abc(Opcode.MOVE, 1, 0, 0), // copied header with shared body and exit
    ad(initialTest, 1, -3),
    ad(Opcode.JUMP, 0, -8),
  ],
});

it.each([
  [Opcode.JUMPIFNOT, false, false],
  [Opcode.JUMPIF, false, true],
  [Opcode.JUMPIFNOT, true, true],
] as const)("coalesces only an equivalent while pre-test with no trusted scope (%s, debug=%s)",
  (initialTest, debug, keepCopy) => {
    const module = decode(fixture(initialTest, debug)).module;
    const normalized = normalizeControlFlow(module).prototypes[0]!;
    expect(module.prototypes[0]!.instructions.find(insn => insn.pc === 10)?.opcode).toBe(initialTest);
    expect(normalized.instructions.some(insn => insn.originalPc === 10)).toBe(keepCopy);
    expect(normalized.instructions.some(insn => insn.opcode === Opcode.JUMPBACK)).toBe(true);
  });
