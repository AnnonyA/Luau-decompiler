import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { decodeBytecode } from "../src/decode/Decoder.ts";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { Opcode } from "../src/decode/Opcode.ts";

it.each([["shared-parity-divisor", 1], ["different-parity-update", 2]] as const)(
  "retains distinct counter updates and the real poll (%s)",
  (fixture, updates) => {
    const bytes = readFileSync(new URL(`./fixtures/shared-parity-divisor/${fixture}.luauc`, import.meta.url));
    const module = decodeBytecode(bytes, {opcodeEncoding: "official"}).module;
    const normalized = normalizeControlFlow(module).prototypes[0]!;
    expect(normalized.instructions.filter(i => i.opcode === Opcode.ADD)).toHaveLength(updates);
    const polls = normalized.instructions.filter(i => i.opcode === Opcode.JUMPBACK);
    expect(polls).toHaveLength(1);
    expect(polls[0]?.jumpTarget).toBe(normalized.instructions.find(i => i.opcode === Opcode.ADD)!.pc - 1);
  },
);

it.each([["immediate-parity-reentry", 1], ["different-immediate-update", 2]] as const)(
  "uses one exact immediate update without moving the poll (%s)",
  (fixture, updates) => {
    const bytes = readFileSync(new URL(`./fixtures/immediate-parity-reentry/${fixture}.luauc`, import.meta.url));
    const p = normalizeControlFlow(decodeBytecode(bytes, {opcodeEncoding: "official"}).module).prototypes[0]!;
    const adds=p.instructions.filter(i=>i.opcode===Opcode.ADDK);
    expect(adds).toHaveLength(updates);
    expect(p.instructions.filter(i=>i.opcode===Opcode.JUMPBACK).map(i=>i.jumpTarget)).toEqual([adds[0]!.pc]);
  },
);
