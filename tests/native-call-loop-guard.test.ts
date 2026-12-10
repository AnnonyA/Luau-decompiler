import {expect,it} from 'vitest';
import {normalizeControlFlow, threadFirstNumericComparison} from '../src/decode/NormalizeControlFlow.ts';
import {abc,ad,decode,Opcode,proto} from './helpers.ts';

it.each(['identical','different callee','different result count'] as const)(
  'keeps the exact fixed call on each loop test (%s)', variant=>{
    const n=Opcode;
    const {module}=decode(proto({numParams:5,maxStackSize:8,constants:[{kind:'number',value:1}],instructions:[
      ad(n.JUMPIFNOT,0,6),        // 0 -> canonical 7
      abc(n.MOVE,5,1,0),          // copied call begins
      abc(n.CALL,5,1,2),
      ad(n.JUMPIFNOT,5,8),        // 3 -> 12
      ad(n.JUMP,0,5),             // 4 -> 10
      abc(n.NOP,0,0,0),abc(n.NOP,0,0,0),
      abc(n.MOVE,5,variant==='different callee'?3:1,0), // 7
      abc(n.CALL,5,1,variant==='different result count'?3:2),
      ad(n.JUMPIFNOT,5,2),        // 9 -> 12
      abc(n.ADDK,4,4,0),
      ad(n.JUMPBACK,0,-5),        // 11 -> 7
      abc(n.RETURN,4,2,0),
    ]}));
    const p=normalizeControlFlow(module).prototypes[module.mainProtoId]!;
    expect(p.instructions.filter(i=>i.opcode===n.CALL)).toHaveLength(variant==='identical'?1:2);
    expect(p.instructions.some(i=>i.opcode===n.JUMPBACK)).toBe(true);
  }
);

it.each(['known continue','known exit','unknown'] as const)(
  'threads a known first numeric edge without touching the polling test (%s)', variant=>{
    const n=Opcode;
    const {module}=decode(proto({numParams:2,maxStackSize:7,constants:[{kind:'number',value:1}],instructions:[
      variant==='unknown'?abc(n.MOVE,2,1,0):ad(n.LOADN,2,variant==='known exit'?4:0),
      ad(n.LOADN,3,3),
      ad(n.JUMPIFNOT,0,4),        // 2 -> 7; external source
      ad(n.JUMP,0,0),             // 3 -> body at 4
      abc(n.ADDK,2,2,0),
      ad(n.JUMPBACK,0,1),         // 5 -> 7; interrupt stays
      abc(n.NOP,0,0,0),
      ad(n.JUMPIFNOTLT,2,2),3,    // 7 -> exit 10, otherwise body
      ad(n.JUMP,0,-6),            // 9 -> 4
      abc(n.RETURN,2,2,0),
    ]}));
    const p=threadFirstNumericComparison(module.prototypes[module.mainProtoId]!);
    expect(p.instructions.find(i=>i.pc===2)?.jumpTarget).toBe(variant==='known continue'?4:7);
    expect(p.instructions.find(i=>i.pc===5)?.jumpTarget).toBe(7);
  }
);

it.each(['private literal','observed literal','unproven bound','unknown counter','different other route'] as const)(
  'only skips a numeric guard with an unobserved literal write (%s)', variant=>{
    const n=Opcode;
    const {module}=decode(proto({numParams:2,maxStackSize:7,constants:[{kind:'number',value:1}],instructions:[
      variant==='unknown counter'?abc(n.MOVE,2,1,0):ad(n.LOADN,2,0),
      ad(n.JUMPIFNOT,0,4),       // 1 -> guard at 6; otherwise enter the body
      variant==='observed literal'?abc(n.MOVE,4,3,0):
        variant==='different other route'?ad(n.JUMP,0,7):abc(n.NOP,0,0,0),
      abc(n.ADDK,2,2,0),
      ad(n.JUMPBACK,0,1),        // 4 -> 6; the test must still execute every later trip
      abc(n.NOP,0,0,0),
      variant==='unproven bound'?abc(n.MOVE,3,1,0):ad(n.LOADN,3,3),
      ad(n.JUMPIFNOTLT,2,2),3,   // 7 -> 10 (exit) or 9 (body adapter)
      ad(n.JUMP,0,variant==='different other route'?-7:-8),
      abc(n.RETURN,2,2,0),
    ]}));
    const p=threadFirstNumericComparison(module.prototypes[module.mainProtoId]!);
    expect(p.instructions.find(i=>i.pc===1)?.jumpTarget).toBe(variant==='private literal'?2:6);
    expect(p.instructions.find(i=>i.pc===4)?.jumpTarget).toBe(6);
    expect(p.instructions.find(i=>i.pc===7)?.jumpTarget).toBe(10);
  }
);

it.each([1,2])('only joins copies of the same bound-slot overwrite (%s)', copied=>{
  const n=Opcode;
  const {module}=decode(proto({numParams:2,maxStackSize:7,instructions:[
    ad(n.LOADN,2,0),
    ad(n.JUMPIFNOT,0,4),       // 1 -> guard at 6, otherwise enter at 2
    ad(n.LOADN,3,1),
    abc(n.ADD,2,2,3),
    ad(n.JUMPBACK,0,1),        // 4 -> 6
    abc(n.NOP,0,0,0),
    ad(n.LOADN,3,3),
    ad(n.JUMPIFNOTLT,2,3),3,   // 7 -> 11 (exit) or 9 (copied entry)
    ad(n.LOADN,3,copied),
    ad(n.JUMP,0,-8),           // 10 -> shared update at 3
    abc(n.RETURN,2,2,0),
  ]}));
  const p=threadFirstNumericComparison(module.prototypes[module.mainProtoId]!);
  expect(p.instructions.find(i=>i.pc===1)?.jumpTarget).toBe(copied===1?2:6);
  expect(p.instructions.find(i=>i.pc===4)?.jumpTarget).toBe(6);
  expect(p.instructions.find(i=>i.pc===10)?.jumpTarget).toBe(3);
});

it.each(['identical', 'different increment', 'known exit', 'unknown counter', 'other entry', 'poll on entry'] as const)(
  'retains the common guard and the identical numeric update for a REF cell (%s)', variant => {
    const n = Opcode;
    const child = proto({numUpvalues: 1, instructions: [abc(n.GETUPVAL, 0, 0, 0), abc(n.RETURN, 0, 2, 0)]});
    const {module} = decode(proto({numParams: 2, maxStackSize: 7, children: [child],
      constants: [{kind: 'number', value: 1}, {kind: 'number', value: 2}], instructions: [
        variant === 'other entry' ? ad(n.JUMPIF, 1, 2) : abc(n.NOP, 0, 0, 0),
        variant === 'unknown counter' ? abc(n.MOVE, 2, 1, 0) : ad(n.LOADN, 2, variant === 'known exit' ? 4 : 0),
        ad(n.JUMPIFNOT, 0, 7),         // 2 -> guard at 10, otherwise enter at 3
        ad(n.LOADN, 3, 3),
        abc(n.ADDK, 2, 2, 0),
        ad(variant === 'poll on entry' ? n.JUMPBACK : n.JUMP, 0, 0), // 5 -> 6
        ad(n.NEWCLOSURE, 4, 0),         // common body
        abc(n.CAPTURE, 1, 3, 0),
        abc(n.CLOSEUPVALS, 3, 0, 0),
        ad(n.JUMPBACK, 0, 0),           // 9 -> guard, poll must remain
        ad(n.LOADN, 3, 3),
        ad(n.JUMPIFNOTLT, 2, 3), 3,     // 11 -> 15 or repeated update
        abc(n.ADDK, 2, 2, variant === 'different increment' ? 1 : 0),
        ad(n.JUMP, 0, -9),             // 14 -> common body at 6
        abc(n.RETURN, 2, 2, 0),
      ]}));
    const p = threadFirstNumericComparison(module.prototypes[module.mainProtoId]!);
    expect(p.instructions.find(i => i.pc === 3)?.opcode).toBe(variant === 'identical' ? n.JUMP : n.LOADN);
    if (variant === 'identical') expect(p.instructions.find(i => i.pc === 3)?.jumpTarget).toBe(10);
    expect(p.instructions.find(i => i.pc === 7)?.capture?.source).toBe(3);
    expect(p.instructions.find(i => i.pc === 8)?.opcode).toBe(n.CLOSEUPVALS);
    expect(p.instructions.find(i => i.pc === 9)?.opcode).toBe(n.JUMPBACK);
    expect(p.instructions.find(i => i.pc === 9)?.jumpTarget).toBe(10);
  },
);

it.each(['identical', 'different bound', 'already exits', 'poll on entry', 'distinct entry'] as const)(
  'joins the first copied bound write before one physical REF-cell entry (%s)', variant => {
    const n = Opcode;
    const child = proto({numUpvalues: 1, instructions: [abc(n.GETUPVAL, 0, 0, 0), abc(n.RETURN, 0, 2, 0)]});
    const {module} = decode(proto({numParams: 1, maxStackSize: 7, children: [child],
      constants: [{kind: 'number', value: 1}], instructions: [
        ad(n.LOADN, 2, variant === 'already exits' ? 4 : 0),
        ad(n.JUMPIFNOT, 0, 7),         // 1 -> guard at 9, otherwise enter at 2
        ad(n.LOADN, 3, variant === 'different bound' ? 2 : 3),
        ad(variant === 'poll on entry' ? n.JUMPBACK : n.JUMP, 0, variant === 'distinct entry' ? 1 : 0),
        abc(n.ADDK, 2, 2, 0),          // common physical update
        ad(n.NEWCLOSURE, 4, 0),
        abc(n.CAPTURE, 1, 3, 0),
        abc(n.CLOSEUPVALS, 3, 0, 0),
        ad(n.JUMPBACK, 0, 0),          // 8 -> guard, poll must remain
        ad(n.LOADN, 3, 3),
        ad(n.JUMPIFNOTLT, 2, 2), 3,    // 10 -> 13 (exit), otherwise body
        ad(n.JUMP, 0, -9),             // 12 -> 4
        abc(n.RETURN, 2, 2, 0),
      ]}));
    const p = threadFirstNumericComparison(module.prototypes[module.mainProtoId]!);
    const entry = p.instructions.find(i => i.pc === 2);
    expect(entry?.opcode).toBe(variant === 'identical' ? n.JUMP : n.LOADN);
    if (variant === 'identical') expect(entry?.jumpTarget).toBe(9);
    expect(p.instructions.find(i => i.pc === 6)?.capture?.source).toBe(3);
    expect(p.instructions.find(i => i.pc === 7)?.opcode).toBe(n.CLOSEUPVALS);
    expect(p.instructions.find(i => i.pc === 8)?.opcode).toBe(n.JUMPBACK);
  },
);

it.each(['identical', 'different step', 'different consumer', 'poll on entry'] as const)(
  'keeps a copied primitive step load before a shared REF-cell entry (%s)', variant => {
    const n = Opcode;
    const child = proto({numUpvalues: 1, instructions: [abc(n.GETUPVAL, 0, 0, 0), abc(n.RETURN, 0, 2, 0)]});
    const {module} = decode(proto({numParams: 1, maxStackSize: 7, children: [child],
      constants: [{kind: 'number', value: 1}, {kind: 'number', value: 2}], instructions: [
        ad(n.LOADN, 2, 0),
        ad(n.JUMPIFNOT, 0, 8),          // 1 -> 10
        ad(n.LOADN, 3, 3),
        ad(n.LOADK, 6, 0),
        ad(variant === 'poll on entry' ? n.JUMPBACK : n.JUMP, 0, 0),
        abc(n.ADD, 2, 2, variant === 'different consumer' ? 3 : 6),
        ad(n.NEWCLOSURE, 4, 0),
        abc(n.CAPTURE, 1, 3, 0),
        abc(n.CLOSEUPVALS, 3, 0, 0),
        ad(n.JUMPBACK, 0, 0),           // 9 -> 10
        ad(n.LOADN, 3, 3),
        ad(n.JUMPIFNOTLT, 2, 4), 3,     // 11 -> 16, otherwise repeated step literal
        ad(n.LOADK, 6, variant === 'different step' ? 1 : 0),
        ad(n.JUMP, 0, -10),             // 14 -> shared ADD at 5
        abc(n.NOP, 0, 0, 0),
        abc(n.RETURN, 2, 2, 0),
      ]}));
    const p = threadFirstNumericComparison(module.prototypes[module.mainProtoId]!);
    const entry = p.instructions.find(i => i.pc === 2);
    expect(entry?.opcode).toBe(variant === 'identical' ? n.JUMP : n.LOADN);
    if (variant === 'identical') expect(entry?.jumpTarget).toBe(10);
    expect(p.instructions.find(i => i.pc === 9)?.opcode).toBe(n.JUMPBACK);
    expect(p.instructions.find(i => i.pc === 7)?.capture?.source).toBe(3);
  },
);
