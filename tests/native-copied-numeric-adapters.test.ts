import {expect,it} from 'vitest';
import {joinCopiedNumericCallBody,joinCopiedNumericPrepStepAdapters} from '../src/decode/LoopEntryGuards.ts';
import {encodeE} from '../src/decode/Opcode.ts';
import {abc,ad,decode,Opcode,proto,strings} from './helpers.ts';

it.each(['equal call','different global','different value','polling tail'] as const)(
  'rejoins a copied numeric call body only for the same native effects (%s)',variant=>{
    const n=Opcode;
    const {module}=decode(proto({numParams:1,maxStackSize:8,constants:strings("print","other"),instructions:[
      ad(n.LOADN,2,3),ad(n.LOADN,3,1),ad(n.LOADN,4,1),
      ad(n.FORNPREP,2,11), ad(n.JUMPIF,0,5),      // first clone at 5; canonical at 10
      abc(n.GETGLOBAL,5,0,0),0,abc(n.MOVE,6,4,0),abc(n.CALL,5,2,1),
      variant==='polling tail'?encodeE(n.JUMPX,4):ad(n.JUMP,0,4),
      abc(n.GETGLOBAL,5,0,0),variant==='different global'?1:0,
      abc(n.MOVE,6,variant==='different value'?3:4,0),abc(n.CALL,5,2,1),
      ad(n.FORNLOOP,2,-5),abc(n.RETURN,0,1,0),
    ]}));
    const input=module.prototypes[module.mainProtoId]!;
    const output=joinCopiedNumericCallBody(input);
    expect(output.instructions.find(i=>i.pc===4)?.opcode).toBe(variant==='equal call'?n.JUMP:n.JUMPIF);
    expect(output.instructions.find(i=>i.pc===14)?.jumpTarget).toBe(10);
  });

it.each(['equal adapters','different exit','different latch entry','polling adapter'] as const)(
  'joins only identical numeric setup and exit packets (%s)',variant=>{
    const n=Opcode;
    const {module}=decode(proto({maxStackSize:9,constants:strings("print"),instructions:[
      ad(n.LOADN,2,3),ad(n.LOADN,3,1),ad(n.LOADN,4,1),
      ad(n.FORNPREP,2,11),                     // 3 -> copy of exit packet at 15
      abc(n.MOVE,5,4,0),                        // 4: ordinary first entry
      abc(n.GETGLOBAL,6,0,0),0,abc(n.MOVE,7,5,0),abc(n.CALL,6,2,1),
      ad(n.FORNLOOP,2,1),                       // 9 -> another entry copy at 11
      ad(n.JUMP,0,2),                           // 10 -> real exhaustion packet
      abc(n.MOVE,5,variant==='different latch entry'?3:4,0),
      variant==='polling adapter'?encodeE(n.JUMPX,-8):ad(n.JUMP,0,-8), // 12 -> 5
      ad(n.LOADN,6,42),ad(n.JUMP,0,2),          // 13-14: step exit
      ad(n.LOADN,6,variant==='different exit'?43:42),ad(n.JUMP,0,0), // 15-16: prep exit
      abc(n.RETURN,6,2,0),
    ]}));
    const input=module.prototypes[module.mainProtoId]!;
    const output=joinCopiedNumericPrepStepAdapters(input);
    expect(output.instructions.find(i=>i.pc===3)?.jumpTarget).toBe(variant==='equal adapters'?10:15);
    expect(output.instructions.find(i=>i.pc===9)?.jumpTarget).toBe(variant==='equal adapters'?4:11);
  });

it.each(['same method','different key','different argument','different exit','polling tail'] as const)(
  'unifies exact fixed-result method packets without skipping their consumer (%s)',variant=>{
    const n=Opcode;
    const {module}=decode(proto({numParams:2,maxStackSize:9,constants:strings('read','other'),instructions:[
      ad(n.LOADN,2,3),ad(n.LOADN,3,1),ad(n.LOADN,4,1),
      ad(n.FORNPREP,2,variant==='different exit'?14:13), // 3 -> exhaustion at 17
      ad(n.JUMPIF,0,5),                                  // 4 -> canonical packet at 10
      abc(n.MOVE,7,4,0),abc(n.NAMECALL,5,1,0),0,abc(n.CALL,5,3,2),
      variant==='polling tail'?encodeE(n.JUMPX,4):ad(n.JUMP,0,4),
      abc(n.MOVE,7,variant==='different argument'?3:4,0),
      abc(n.NAMECALL,5,1,0),variant==='different key'?1:0,abc(n.CALL,5,3,2),
      abc(n.MOVE,0,5,0),ad(n.JUMP,0,0),                   // use result, then visit latch
      ad(n.FORNLOOP,2,-7),abc(n.RETURN,0,2,0),
      ad(n.LOADN,0,42),abc(n.RETURN,0,2,0),
    ]}));
    const out=joinCopiedNumericCallBody(module.prototypes[0]!);
    expect(out.instructions.find(i=>i.pc===4)?.opcode).toBe(variant==='same method'?n.JUMP:n.JUMPIF);
    expect(out.instructions.find(i=>i.pc===14)?.opcode).toBe(n.MOVE);
    expect(out.instructions.find(i=>i.pc===16)?.jumpTarget).toBe(10);
  });
