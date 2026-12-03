import {expect,it} from 'vitest';
import {restorePeeledCapturedWhileEntry,shareRefResetRepeat} from '../src/decode/NormalizeControlFlow.ts';
import {abc,ad,decode,Opcode,proto} from './helpers.ts';

it.each(['equivalent','changed threshold','changed capture','changed exit','changed poll','overwritten seed'] as const)(
  'joins a peeled closure only when actual first equality and ordered paths agree (%s)',variant=>{
    const n=Opcode;
    const closure=variant==='overwritten seed'?2:3;
    const child=proto({maxStackSize:3,numUpvalues:2,instructions:[abc(n.GETUPVAL,0,0,0),abc(n.RETURN,0,2,0)]});
    const {module}=decode(proto({numParams:2,maxStackSize:8,children:[child],instructions:[
      ad(n.LOADN,2,0),ad(n.LOADNIL,closure,0),
      ad(n.JUMPIF,1,9),                          // 2 -> 12
      ad(n.LOADN,5,1),abc(n.ADD,2,2,5),abc(n.MOVE,4,2,0),
      ad(n.NEWCLOSURE,closure,0),abc(n.CAPTURE,1,2,0),abc(n.CAPTURE,0,4,0),
      ad(n.JUMPIFLE,0,14),2,                    // 9 -> 24
      ad(variant==='changed poll'?n.JUMP:n.JUMPBACK,0,0), // 11 -> 12
      ad(n.LOADN,5,1),abc(n.ADD,2,2,5),abc(n.MOVE,4,2,0),
      ad(n.LOADN,5,variant==='changed threshold'?2:1),ad(n.JUMPIFNOTEQ,4,4),5,
      ad(n.NEWCLOSURE,closure,0),abc(n.CAPTURE,1,2,0),abc(n.CAPTURE,0,variant==='changed capture'?5:4,0),
      ad(n.JUMPIFLE,0,variant==='changed exit'?3:2),2,
      ad(n.JUMP,0,-13),                           // 23 -> 11
      abc(n.CLOSEUPVALS,2,0,0),abc(n.RETURN,closure,2,0),
    ]}));
    const input=module.prototypes[module.mainProtoId]!;
    const result=restorePeeledCapturedWhileEntry(input,module.prototypes);
    expect(result.instructions.find(i=>i.pc===2)?.opcode).toBe(variant==='equivalent'?n.JUMP:n.JUMPIF);
    expect(result.instructions.find(i=>i.pc===11)?.jumpTarget).toBe(12);
  });

it.each(['fresh cell','different multiplier','no close','different capture'] as const)(
  'leaves the close in place and only rejoins identical captured initializers (%s)',variant=>{
    const n=Opcode;
    const child=proto({maxStackSize:2,numUpvalues:1,instructions:[abc(n.GETUPVAL,0,0,0),abc(n.RETURN,0,2,0)]});
    const {module}=decode(proto({numParams:1,maxStackSize:6,children:[child],
      constants:[{kind:'number',value:2},{kind:'number',value:3}],instructions:[
        ad(n.LOADN,1,0),abc(n.MULK,2,1,0),abc(n.MOVE,4,2,0),
        ad(n.NEWCLOSURE,3,0),abc(n.CAPTURE,1,variant==='different capture'?4:2,0),
        abc(n.ADDK,1,1,0),ad(n.JUMPIFNOT,0,3),  // 6 -> 10
        variant==='no close'?abc(n.MOVE,4,4,0):abc(n.CLOSEUPVALS,2,0,0),
        abc(n.MULK,2,1,variant==='different multiplier'?1:0),
        ad(n.JUMP,0,-8),                        // 9 -> 2
        abc(n.CLOSEUPVALS,2,0,0),abc(n.RETURN,3,2,0),
      ]}));
    const input=module.prototypes[module.mainProtoId]!;
    const result=shareRefResetRepeat(input,module.prototypes);
    expect(result.instructions.find(i=>i.pc===8)?.opcode).toBe(variant==='fresh cell'?n.JUMP:n.MULK);
    expect(result.instructions.find(i=>i.pc===7)?.opcode).toBe(variant==='no close'?n.MOVE:n.CLOSEUPVALS);
    if(variant==='fresh cell')expect(result.instructions.find(i=>i.pc===8)?.jumpTarget).toBe(1);
  });
