import {expect, it} from "vitest";
import {writeBytecode} from "../src/decode/BytecodeWriter.ts";
import {layoutControlFlow} from "../src/decode/ControlFlowLayout.ts";
import {decodeBytecode} from "../src/decode/Decoder.ts";
import {encodeAbc, encodeAd, encodeE, Opcode} from "../src/decode/Opcode.ts";

function permutedBranch(bodyLength: number) {
  // The old conditional jumps back two words to a short bridge. Layout puts
  // that bridge after a long fallthrough body, plus one generated edge.
  const instructions = [
    encodeAd(Opcode.JUMP, 0, 1), encodeE(Opcode.JUMPX, bodyLength + 1),
    encodeAd(Opcode.JUMPIFNOT, 0, -2),
    ...new Array<number>(bodyLength).fill(encodeAbc(Opcode.NOP, 0, 0, 0)),
    encodeAbc(Opcode.RETURN, 0, 1, 0),
  ];
  const input = writeBytecode({maxStackSize: 1, numParams: 1, numUpvalues: 0, instructions},
    {version: 6, typesVersion: 1});
  return decodeBytecode(input, {opcodeEncoding: "official"}).module.prototypes[0]!;
}

it("keeps an encodable short conditional at the signed range boundary", () => {
  const original = permutedBranch(32766);
  const output = layoutControlFlow(original);
  expect(output).not.toBe(original);
  const branch = output.instructions[1]!;
  expect(branch).toMatchObject({opcode: Opcode.JUMPIFNOT, d: 32767, originalPc: 2});
  const target = output.instructions.find(i => i.pc === branch.jumpTarget);
  expect(target).toMatchObject({opcode: Opcode.JUMPX, originalPc: 1});
  const generatedBridge = output.instructions[32768]!;
  expect(generatedBridge.opcode).toBe(Opcode.JUMP);
  expect(generatedBridge.originalPc).toBeUndefined();
});

it("keeps the original prototype when relocation exceeds the signed range", () => {
  const original = permutedBranch(32767);
  expect(layoutControlFlow(original)).toBe(original);
  expect(original.instructions[2]).toMatchObject({opcode: Opcode.JUMPIFNOT, d: -2, jumpTarget: 1});
});
