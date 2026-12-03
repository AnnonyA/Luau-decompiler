import {expect,it} from 'vitest';
import {normalizeControlFlow} from '../src/decode/NormalizeControlFlow.ts';
import {abc,ad,decode,Opcode,proto} from './helpers.ts';

it.each(['equal', 'different operand', 'different route'] as const)(
  'rejoins a numeric prep selector only when both prefixes match (%s)',variant=>{
    const original=decode(proto({numParams:2,maxStackSize:8,instructions:[
      abc(Opcode.MOVE,2,1,0),        // unknown iteration limit
      ad(Opcode.LOADN,3,1),
      ad(Opcode.LOADN,4,1),
      ad(Opcode.LOADN,5,0),
      ad(Opcode.FORNPREP,2,4),        // 4 -> 9, fall to 5
      ad(Opcode.JUMPIF,0,4),          // 5 -> 10, fall to 6
      abc(Opcode.ADD,5,5,4),          // 6: body A
      ad(Opcode.JUMP,0,0),            // 7 -> 8
      ad(Opcode.FORNLOOP,2,1),        // 8 -> 10, fall to 9
      abc(Opcode.RETURN,5,2,0),       // 9
      abc(Opcode.ADD,5,5,variant==='different operand'?3:4), // 10: body B
      ad(Opcode.JUMPIF,1,1),          // 11 -> 13, fall to 12
      ad(Opcode.JUMP,0,-5),           // 12 -> 8
      ad(Opcode.JUMP,0,variant==='different route'?-5:-6), // 13 -> 9 or 8
    ]})).module;
    const p=normalizeControlFlow(original).prototypes[original.mainProtoId]!;
    const latch=p.instructions.find(i=>i.opcode===Opcode.FORNLOOP)!;
    const entry=p.instructions.find(i=>i.pc===latch.jumpTarget)!;
    expect(entry.originalPc??entry.pc).toBe(variant==='equal'?6:10);
  },
);
