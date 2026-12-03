import {expect,it} from 'vitest';
import {normalizeControlFlow} from '../src/decode/NormalizeControlFlow.ts';
import {abc,ad,decode,Opcode,proto,strings} from './helpers.ts';

it.each(['same read','different global','swapped route'] as const)(
  'joins exact guarded global reads without dropping the continuing read (%s)',variant=>{
    const n=Opcode;
    const {module}=decode(proto({numParams:4,maxStackSize:8,
      constants:[...strings('enabled','other'),{kind:'number',value:1}],
      instructions:[
        ad(n.JUMPIFNOT,0,6),                   // 0 -> 7, fall to copied guard
        abc(n.GETGLOBAL,1,0,0),0,              // 1+2
        ad(variant==='swapped route'?n.JUMPIF:n.JUMPIFNOT,1,10), // 3 -> 14
        ad(n.JUMP,0,5),                        // 4 -> 10
        abc(n.NOP,0,0,0),abc(n.NOP,0,0,0),     // 5,6
        abc(n.GETGLOBAL,1,0,0),variant==='different global'?1:0, // 7+8
        ad(n.JUMPIFNOT,1,4),                   // 9 -> 14
        abc(n.ADDK,3,3,2),                     // 10
        ad(n.JUMPBACK,0,-5),                   // 11 -> 7
        abc(n.NOP,0,0,0),abc(n.NOP,0,0,0),     // 12,13
        abc(n.RETURN,3,2,0),                   // 14
      ]}));
    const p=normalizeControlFlow(module).prototypes[module.mainProtoId]!;
    expect(p.instructions.filter(i=>i.opcode===n.GETGLOBAL)).toHaveLength(variant==='same read'?1:2);
    expect(p.instructions.some(i=>i.opcode===n.JUMPBACK)).toBe(true);
  },
);
