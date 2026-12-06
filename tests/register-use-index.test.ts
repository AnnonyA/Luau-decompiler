import {expect, it} from 'vitest';
import type {DecodedInstruction} from '../src/decode/DecodedInstruction.ts';
import {indexRegisterUses} from '../src/reconstruct/RegisterUseIndex.ts';

it('agrees with prefix-to-overwrite scans, including explicit and inferred open arguments', () => {
  const registerCount = 16;
  let state = 9132;
  const gen = (n: number) => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) >>> 8) % n;
  let nextPc = 2;
  const instructions = Array.from({length: 178}, () => {
    const pc = nextPc; nextPc += 1 + gen(3);
    return {
      pc, a: gen(registerCount), defs: Array.from({length: gen(4)}, () => gen(registerCount)),
      uses: Array.from({length: gen(8)}, () => gen(registerCount)),
    } as DecodedInstruction;
  });
  const acceptsUses = (insn: DecodedInstruction) => insn.pc % 11 !== 0;
  const openArgumentEnd = (insn: DecodedInstruction) => insn.pc % 2 ? undefined :
    insn.pc % 3 ? registerCount : 12;
  const indexed = indexRegisterUses(instructions, registerCount, 10000, acceptsUses, openArgumentEnd)!;
  for (let startPc = 0; startPc < nextPc + 1; startPc++) {
    for (let register = 0; register < registerCount; register++) {
      let count = 0, firstWrite = Infinity;
      for (const i of instructions) {
        if (i.pc < startPc) continue;
        const multiplicity = i.uses.filter(operand => operand === register).length;
        const inferred = register > i.a && register < (openArgumentEnd(i) ?? 0);
        if (multiplicity && acceptsUses(i) || inferred) count += Math.max(1, multiplicity);
        if (i.defs.includes(register)) { firstWrite = i.pc; break; }
      }
      expect(indexed.query(register, startPc)).toEqual({count, firstWrite});
    }
  }
  expect(indexRegisterUses(instructions, registerCount, 30, acceptsUses, openArgumentEnd)).toBeUndefined();
});
