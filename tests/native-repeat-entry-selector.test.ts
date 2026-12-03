import {expect,it} from 'vitest';
import {normalizeControlFlow} from '../src/decode/NormalizeControlFlow.ts';
import {abc,ad,decode,Opcode,proto} from './helpers.ts';

it.each(['equal','different copied addition','different copied exit'] as const)(
  'merges only equivalent peeled repeat entries (%s)', variant=>{
    const constants=[{kind:'number' as const,value:1},{kind:'number' as const,value:2}];
    const n=Opcode;
    const {module}=decode(proto({numParams:2,maxStackSize:8,constants,instructions:[
      ad(n.LOADN,2,0),                 // 0 counter
      ad(n.LOADN,3,0),                 // 1 accrued
      ad(n.JUMPIF,0,10),               // 2 selector -> 13, fall 3
      abc(n.ADDK,2,2,0),               // 3 initially peeled entry
      ad(n.JUMPXEQKN,2,5),1,           // 4 -> 10, or 6
      abc(n.ADD,3,3,2),                // 6 visible update
      ad(n.JUMPIFLE,1,12),2,           // 7 -> 20, or 9
      ad(n.JUMP,0,5),                  // 9 -> 15
      ad(n.JUMPIFLE,1,9),2,            // 10 -> 20, or 12
      ad(n.JUMP,0,2),                  // 12 -> 15
      abc(n.ADDK,2,2,variant==='different copied addition'?1:0), // 13 duplicate
      ad(n.JUMP,0,variant==='different copied exit'?5:-11),      // 14 -> 4, or 20
      abc(n.ADDK,2,2,0),               // 15 cyclic entry
      ad(n.JUMPXEQKN,2,-7),1,          // 16 -> 10, or 18
      ad(n.JUMP,0,-13),                // 18 -> 6
      abc(n.NOP,0,0,0),                // 19
      abc(n.RETURN,3,2,0),             // 20
    ]}));
    const p=normalizeControlFlow(module).prototypes[module.mainProtoId]!;
    const selector=p.instructions.find(i => (i.originalPc??i.pc)===2);
    // Compaction can remove the selector's no-op jump entirely.
    expect(selector?.opcode===n.JUMPIF).toBe(variant!=='equal');
  },
);
