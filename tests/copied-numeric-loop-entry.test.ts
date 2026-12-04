import { nativeChildOutput } from "./native-child-output.ts";
import { expect, it } from "vitest";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto, sourceOf } from "./helpers.ts";

const fixture = (second: Opcode, locals = false) => proto({
  maxStackSize: 4,
  locals: locals ? [{ name: "sum", register: 3, startPc: 4, endPc: 13 }] : [],
  instructions: [
    ad(Opcode.LOADN, 0, 3), ad(Opcode.LOADN, 1, 1), ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 3, 0),
    ad(Opcode.FORNPREP, 0, 3),
    abc(Opcode.ADD, 3, 3, 2), ad(Opcode.JUMP, 0, 2), abc(Opcode.RETURN, 3, 2, 0),
    abc(Opcode.RETURN, 3, 2, 0), ad(Opcode.FORNLOOP, 0, 1), ad(Opcode.JUMP, 0, -3),
    abc(second, 3, 3, 2), ad(Opcode.JUMP, 0, -4),
  ],
});

it("relinks identical first and subsequent numeric iterations", () => {
  const input = fixture(Opcode.ADD);
  const module = decode(input).module;
  const before = module.prototypes[0]!;
  const after = normalizeControlFlow(module).prototypes[0]!;
  const step = after.instructions.find(insn => insn.opcode === Opcode.FORNLOOP)!;
  expect(before.instructions.find(insn => insn.opcode === Opcode.FORNLOOP)?.jumpTarget).toBe(11);
  const target = after.instructions.find(insn => insn.pc === step.jumpTarget);
  expect(target?.originalPc).toBe(5);
  expect(after.instructions.some(insn => insn.originalPc === 11)).toBe(false);
  const source = sourceOf(input);
  expect(source).toMatch(/for \w+ = 1, 3 do/);
  expect(source).toMatch(/\+=/);
});

it.each([[Opcode.SUB, false], [Opcode.ADD, true]] as const)(
  "keeps an inequivalent copy or a trusted debug interval (second=%s, debug=%s)",
  (second, locals) => {
    const input = fixture(second, locals);
    const after = normalizeControlFlow(decode(input).module).prototypes[0]!;
    const step = after.instructions.find(insn => insn.opcode === Opcode.FORNLOOP)!;
    const target = after.instructions.find(insn => insn.pc === step.jumpTarget);
    if (locals) {
      const binding=after.locals.find(i=>i.name==="sum");
      expect(binding?.register).toBe(3);
      for (const origin of [5,11]) {
        const update = after.instructions.find(i=>i.originalPc===origin);
        expect(update?.opcode).toBe(Opcode.ADD);
        expect(update!.pc).toBeGreaterThanOrEqual(binding!.startPc);
        expect(update!.pc).toBeLessThan(binding!.endPc);
      }
      const output = nativeChildOutput(input, "print(run())");
      if (output !== undefined) expect(output).toBe("6\n");
      return;
    }
    // A private first-trip selector is legal; merging ADD and SUB is not.
    expect(after.instructions.find(i => i.originalPc === 5)?.opcode).toBe(Opcode.ADD);
    expect(after.instructions.find(i => i.originalPc === 11)?.opcode).toBe(Opcode.SUB);
    const output = nativeChildOutput(input, "print(run())");
    if (output !== undefined) expect(output).toBe("-4\n");
  },
);
