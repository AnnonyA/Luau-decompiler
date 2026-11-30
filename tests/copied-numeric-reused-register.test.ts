import { expect, it } from "vitest";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";

function fixture(mode: "positive" | "different-exit" | "tied") {
  const operations: Array<number | { opcode: Opcode; a: number; destination: string }> = [];
  const labels = new Map<string, number>();
  const label = (name: string) => labels.set(name, operations.length);
  const op = (word: number) => operations.push(word);
  const jump = (opcode: Opcode, a: number, destination: string) => operations.push({ opcode, a, destination });
  op(ad(Opcode.LOADN, 0, 3));
  op(ad(Opcode.LOADN, 1, 1));
  op(ad(Opcode.LOADN, 2, 1));
  op(ad(Opcode.LOADN, 3, 0));
  jump(Opcode.JUMPIF, 4, 'alt-prep'); // fifth formal is deliberately unknown
  label('prep');
  jump(Opcode.FORNPREP, 0, 'skip');
  label('body');
  op(abc(Opcode.ADD, 3, 3, 2));
  label('step');
  jump(Opcode.FORNLOOP, 0, 'copy');
  jump(Opcode.JUMP, 0, mode === 'different-exit' ? 'other-exhaustion' : 'skip');
  label('skip');
  op(abc(Opcode.RETURN, 3, 2, 0));
  label('copy');
  op(abc(Opcode.ADD, 3, 3, 2));
  jump(Opcode.JUMP, 0, 'step');
  label('alt-prep');
  jump(Opcode.FORNPREP, 0, mode === 'tied' ? 'skip' : 'alt-exit');
  if (mode === 'tied') {
    jump(Opcode.JUMP, 0, 'body');
  } else {
    label('alt-body');
    op(abc(Opcode.SUB, 3, 3, 2));
    jump(Opcode.FORNLOOP, 0, 'alt-body');
    label('alt-exit');
    op(abc(Opcode.RETURN, 3, 2, 0));
  }
  if (mode === 'different-exit') {
    label('other-exhaustion');
    op(ad(Opcode.LOADN, 3, -1));
    op(abc(Opcode.RETURN, 3, 2, 0));
  }
  const instructions = operations.map((word, index) =>
    typeof word === "number" ? word : ad(word.opcode, word.a, labels.get(word.destination)! - index - 1));
  return { labels, input: proto({ maxStackSize: 5, numParams: 5, instructions }) };
}

it.each([
  ["positive", "body"], ["different-exit", "copy"], ["tied", "copy"],
] as const)("requires a unique proved prepare entry and exit when registers are reused (%s)", (mode, expected) => {
  const { input, labels } = fixture(mode);
  const module = decode(input).module;
  const result = normalizeControlFlow(module);
  const insns = result.prototypes[result.mainProtoId]!.instructions;
  const step = insns.find(insn => (insn.originalPc ?? insn.pc) === labels.get("step") && insn.opcode === Opcode.FORNLOOP);
  expect(step).toBeDefined();
  const target = insns.find(insn => insn.pc === step?.jumpTarget);
  expect(target?.originalPc ?? target?.pc).toBe(labels.get(expected));
});
