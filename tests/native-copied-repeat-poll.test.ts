import {expect,it} from 'vitest';
import {discardZeroTripSplitNumericPrep,joinPeeledRepeatBodyThroughPoll} from '../src/decode/NormalizeControlFlow.ts';
import {abc,ad,decode,Opcode,proto} from './helpers.ts';

it.each(['identical','different capture','different bound','extra poll'] as const)(
  'rejoins first and repeated closure bodies only when both routes and polling agree (%s)', variant=>{
    const n=Opcode;
    const child=proto({numUpvalues:1,instructions:[abc(n.GETUPVAL,0,0,0),abc(n.RETURN,0,2,0)]});
    const {module}=decode(proto({numParams:1,maxStackSize:5,children:[child],
      constants:[{kind:'number',value:1}],instructions:[
        ad(n.LOADN,2,0),ad(n.JUMPIFNOT,0,8),               // 1 -> 10
        abc(n.ADDK,2,2,0),ad(n.LOADN,3,3),
        ad(n.NEWCLOSURE,4,0),abc(n.CAPTURE,0,3,0),
        ad(n.JUMPIFLE,3,10),2,                             // 6 -> 17
        ad(n.JUMPBACK,0,1),abc(n.NOP,0,0,0),              // 8 -> 10
        abc(n.ADDK,2,2,0),ad(n.LOADN,3,variant==='different bound'?4:3),
        ad(n.NEWCLOSURE,4,0),abc(n.CAPTURE,0,variant==='different capture'?2:3,0),
        ad(n.JUMPIFLE,3,2),2,                              // 14 -> 17
        ad(variant==='extra poll'?n.JUMPBACK:n.JUMP,0,-9), // 16 -> 8
        abc(n.RETURN,2,2,0),
      ]}));
    const result=joinPeeledRepeatBodyThroughPoll(module.prototypes[module.mainProtoId]!);
    const entry=result.instructions.find(i=>i.pc===2);
    expect(entry?.opcode).toBe(variant==='identical'?n.JUMP:n.ADDK);
    if(variant==='identical') expect(entry?.jumpTarget).toBe(10);
    const poll=result.instructions.find(i=>i.pc===8);
    expect(poll?.opcode).toBe(n.JUMPBACK);
    expect(poll?.jumpTarget).toBe(10);
  });

it.each(['zero trips','has a trip','unknown index','same entry','other exit'] as const)(
  'folds only proven empty split-entry loops and keeps their control registers (%s)', variant=>{
    const n=Opcode;
    const {module}=decode(proto({numParams:1,maxStackSize:4,instructions:[
      variant==='unknown index'?abc(n.MOVE,2,0,0):ad(n.LOADN,2,variant==='has a trip'?0:3),
      ad(n.LOADN,0,1),ad(n.LOADN,1,1),ad(n.FORNPREP,0,7), // 3 -> 11
      ad(n.LOADN,3,8),ad(n.JUMP,0,2),                     // 5 -> 8
      ad(n.LOADN,3,9),ad(n.JUMP,0,0),                     // 7 -> 8
      ad(n.FORNLOOP,0,variant==='same entry'?-5:-3),      // 8 -> 4 or 6
      variant==='other exit'?abc(n.RETURN,3,2,0):ad(n.JUMP,0,1),
      abc(n.NOP,0,0,0),abc(n.RETURN,2,2,0),
    ]}));
    const result=discardZeroTripSplitNumericPrep(module.prototypes[module.mainProtoId]!);
    const prep=result.instructions.find(i=>i.pc===3);
    expect(prep?.opcode).toBe(variant==='zero trips'?n.JUMP:n.FORNPREP);
    expect(prep?.jumpTarget).toBe(11);
    expect(result.instructions.find(i=>i.pc===11)?.a).toBe(2);
  });

it.each(['identical','different output slot','different continuation'] as const)(
  'does not confuse a copied zero-trip exit with another register-window owner (%s)', variant=>{
    const n=Opcode;
    const {module}=decode(proto({maxStackSize:4,instructions:[
      ad(n.LOADN,2,3),ad(n.LOADN,0,1),ad(n.LOADN,1,1),ad(n.FORNPREP,0,7), // 3 -> 11
      ad(n.LOADN,3,8),ad(n.JUMP,0,2),ad(n.LOADN,3,9),ad(n.JUMP,0,0),
      ad(n.FORNLOOP,0,-3),                                                // 8 -> 6
      abc(n.MOVE,3,2,0),ad(n.JUMP,0,2),                                   // 10 -> 13
      abc(n.MOVE,3,variant==='different output slot'?0:2,0),
      ad(n.JUMP,0,variant==='different continuation'?1:0),                // 12 -> 13
      abc(n.RETURN,3,2,0),abc(n.RETURN,2,2,0),
    ]}));
    const result=discardZeroTripSplitNumericPrep(module.prototypes[module.mainProtoId]!);
    expect(result.instructions.find(i=>i.pc===3)?.opcode).toBe(variant==='identical'?n.JUMP:n.FORNPREP);
    expect(result.instructions.find(i=>i.pc===3)?.jumpTarget).toBe(11);
    expect(result.instructions.find(i=>i.pc===11)?.opcode).toBe(n.MOVE);
  });
