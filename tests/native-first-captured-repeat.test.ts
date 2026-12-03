import {expect,it} from 'vitest';
import {restoreFirstCapturedRepeatGuard} from '../src/decode/NormalizeControlFlow.ts';
import {abc,ad,decode,Opcode,proto} from './helpers.ts';

it.each(['equivalent','changed increment','first comparison true','extra write observable','different false edge'] as const)(
  'rejoins a peeled captured repeat only when the first body and exit agree (%s)',variant=>{
    const n=Opcode;
    const child=proto({maxStackSize:2,numUpvalues:1,instructions:[
      abc(n.GETUPVAL,0,0,0),abc(n.RETURN,0,2,0),
    ]});
    const {module}=decode(proto({numParams:2,maxStackSize:8,children:[child],instructions:[
      ad(n.LOADN,2,variant==='first comparison true'?2:0),
      ad(n.JUMPIF,0,3),                    // selector -> full body at 5
      ad(n.LOADN,3,variant==='changed increment'?2:1),
      abc(n.ADD,2,2,3),
      ad(n.JUMP,0,variant==='different false edge'?6:5),
      ad(n.LOADN,3,1),
      abc(n.ADD,2,2,3),
      ad(n.LOADN,4,3),
      ad(n.JUMPIFLE,4,2),2,              // -> true flag at 11
      abc(n.LOADB,5,0,1),
      abc(n.LOADB,5,1,0),
      ad(n.NEWCLOSURE,6,0),
      abc(n.CAPTURE,0,5,0),
      abc(n.SETTABLE,6,1,2),
      ad(n.JUMPIF,5,1),                 // -> return at 17
      ad(n.JUMPBACK,0,-12),             // -> full body at 5
      abc(n.RETURN,variant==='extra write observable'?4:1,2,0),
    ]}));
    const original=module.prototypes[module.mainProtoId]!;
    const updated=restoreFirstCapturedRepeatGuard(original);
    expect(updated.instructions[1]?.opcode).toBe(variant==='equivalent'?n.JUMP:n.JUMPIF);
    expect(updated.instructions[1]?.jumpTarget).toBe(5);
    expect(updated.instructions.find(i=>i.opcode===n.JUMPBACK)?.jumpTarget).toBe(5);
  });
