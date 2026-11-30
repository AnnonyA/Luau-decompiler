import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { computeDominators } from "../src/cfg/Dominators.ts";
import { decodeBytecode } from "../src/decode/Decoder.ts";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { Opcode } from "../src/decode/Opcode.ts";

const bytes = readFileSync(new URL("./fixtures/dual-entry-loop/dual-entry.luauc", import.meta.url));
const original = decodeBytecode(bytes).module;
const loop = normalizeControlFlow(original).prototypes[0]!;
const cfg = buildControlFlowGraph(loop);
const at = (pc: number) => cfg.blocks[cfg.blockOfPc.get(pc)!]!;
const body = at(4);
const latch = at(6);
const initialTest = at(at(2).instructions.at(-1)!.jumpTarget!);

it("keeps the direct entry and the latch's interrupting jumps on every iteration", () => {
  expect(at(0).branch).toBe(at(3).id);
  expect(at(3).fallthrough).toBe(body.id);
  expect(body.instructions.map(i => [i.originalPc, i.opcode])).toEqual([
    [4, Opcode.ADDK], [5, Opcode.JUMPBACK],
  ]);
  expect(body.branch).toBe(latch.id);
  expect(computeDominators(cfg).dominates(body.id, latch.id)).toBe(true);
  for (const test of [latch, initialTest]) {
    const resume = cfg.blocks[test.fallthrough!]!;
    expect(resume.instructions.map(i => [i.originalPc, i.opcode])).toEqual([[8, Opcode.JUMPX]]);
    expect(resume.branch).toBe(body.id);
  }
});

it("checks the limit before entering on the checked route, including its zero-iteration exit", () => {
  expect(at(0).fallthrough).toBe(at(2).id);
  expect(at(2).instructions.at(-1)).toMatchObject({opcode: Opcode.JUMPX, originalPc: 2});
  expect(initialTest.id).not.toBe(latch.id);
  expect(initialTest.instructions).toHaveLength(1);
  expect(initialTest.instructions[0]).toMatchObject({originalPc: 6, opcode: Opcode.JUMPIFNOTLT, a: 3, aux: 2});
  const skip = cfg.blocks[initialTest.branch!]!;
  expect(skip.instructions.map(i => i.opcode)).toEqual([Opcode.JUMP]);
  expect(skip.branch).toBe(at(9).id);
  expect(latch.branch).toBe(at(9).id);
  expect(at(9).instructions.map(i => i.opcode)).toEqual([Opcode.LOADNIL, Opcode.RETURN]);
});
