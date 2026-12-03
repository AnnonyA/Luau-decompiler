import {expect,it} from 'vitest';
import {normalizeControlFlow} from '../src/decode/NormalizeControlFlow.ts';
import {abc,ad,decode,Opcode,proto} from './helpers.ts';

it.each(['equal','different source','observed scratch','changed second test'] as const)(
  'folds repeated tests only for an identical private scratch value (%s)', variant=>{
    const n=Opcode;
    const {module}=decode(proto({numParams:3,maxStackSize:8,instructions:[
      abc(n.MOVE,5,0,0),             // 0 snapshot
      ad(n.JUMPIFNOT,5,1),           // 1 -> 3, or 2
      abc(n.ADD,6,1,2),              // 2 early split value
      ad(n.JUMPIFNOT,variant==='changed second test'?1:5,2), // 3 -> 6, or 4
      abc(n.MOVE,3,6,0),             // 4 early commit
      ad(n.JUMP,0,1),                // 5 -> 7
      abc(n.ADD,3,1,variant==='different source'?0:2), // 6 late value
      ...(variant==='observed scratch'
        ? [abc(n.MOVE,4,6,0),abc(n.RETURN,3,3,0)]
        : [abc(n.RETURN,3,2,0)]),
    ]}));
    const p=normalizeControlFlow(module).prototypes[module.mainProtoId]!;
    const selector=p.instructions.find(i => (i.originalPc??i.pc)===1);
    expect(selector?.opcode===n.JUMPIFNOT).toBe(variant!=='equal');
  },
);

it.each(['same next test','different next test','overwritten next test'] as const)(
  'tracks a following split through unchanged private guard states (%s)', variant=>{
    const n=Opcode;
    const {module}=decode(proto({numParams:3,maxStackSize:8,instructions:[
      abc(n.MOVE,5,0,0),
      ad(n.JUMPIFNOT,5,1),
      abc(n.ADD,6,1,2),
      ad(n.JUMPIFNOT,5,2),
      abc(n.MOVE,3,6,0),
      ad(n.JUMP,0,1),
      abc(n.ADD,3,1,2),
      abc(n.MOVE,5,1,0),
      ad(n.JUMPIFNOT,5,1),
      abc(n.ADD,6,1,2),
      variant==='overwritten next test' ? abc(n.MOVE,5,0,0) : abc(n.NOP,0,0,0),
      ad(n.JUMPIFNOT,variant==='different next test'?0:5,2),
      abc(n.MOVE,4,6,0),
      ad(n.JUMP,0,1),
      abc(n.ADD,4,1,2),
      abc(n.RETURN,3,3,0),
    ]}));
    const p=normalizeControlFlow(module).prototypes[module.mainProtoId]!;
    const selector=p.instructions.find(i => (i.originalPc??i.pc)===1);
    expect(selector?.opcode===n.JUMPIFNOT).toBe(variant!=='same next test');
  },
);
