import {expect,it} from 'vitest';
import {restoreKnownRepeatBreakTest} from '../src/decode/NormalizeControlFlow.ts';
import {abc,ad,decode,Opcode,proto} from './helpers.ts';

it.each(['reset flag','true flag','other slot','other destination'] as const)(
  'rejoins only a proved false reset before a direct repeat restart (%s)',variant=>{
    const n=Opcode;
    const {module}=decode(proto({numParams:2,maxStackSize:10,constants:[{kind:'number',value:1}],instructions:[
      ad(n.LOADN,4,0),abc(n.ADDK,4,4,0),abc(n.LOADB,5,1,0),
      ad(n.LOADN,6,4),ad(n.LOADN,7,1),ad(n.LOADN,8,1),
      ad(n.FORNPREP,6,5),             // 6 -> 12
      ad(n.JUMPIFNOT,1,3),             // 7 -> 11
      abc(n.LOADB,variant==='other slot'?4:5,variant==='true flag'?1:0,0),
      ad(n.JUMP,0,variant==='other destination'?3:-9), // 9 -> 1 or 13
      abc(n.NOP,0,0,0),
      ad(n.FORNLOOP,6,-5),            // 11 -> 7
      ad(n.JUMPIFNOT,5,-12),           // 12 -> 1
      abc(n.RETURN,4,2,0),
    ]}));
    const p=module.prototypes[module.mainProtoId]!;
    const after=restoreKnownRepeatBreakTest(p);
    expect(after.instructions.find(i=>i.pc===9)?.jumpTarget).toBe(
      variant==='reset flag'?12:variant==='other destination'?13:1);
    expect(after.instructions.find(i=>i.pc===11)?.jumpTarget).toBe(7);
  },
);
