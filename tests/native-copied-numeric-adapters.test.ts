import {expect,it} from 'vitest';
import {joinCopiedNumericCallBody,joinCopiedNumericPrepStepAdapters,shareCopiedRepeatCounterEntry,shareCopiedRepeatCounterTest,shareRepeatBodyWithCopiedChecks,splitPeeledNumericLatch} from '../src/decode/LoopEntryGuards.ts';
import {encodeE} from '../src/decode/Opcode.ts';
import {abc,ad,decode,Opcode,proto,strings,importConst} from './helpers.ts';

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

it.each(['ordinary chooser','other body','polling chooser','other exit lookup','polling exit'] as const)(
  'rejoins split numeric prep only when the choice and exit preserve effects (%s)',variant=>{
    const n=Opcode;
    const {module}=decode(proto({numParams:1, maxStackSize:9, constants:strings('print','warn'), instructions:[
      ad(n.LOADN,2,1),ad(n.LOADN,3,1),ad(n.LOADN,4,0),
      ad(n.FORNPREP,2,14), // 3 -> 18, zero-trip exit copy
      ad(n.JUMPIFNOT,0,2), // 4 -> 7
      variant==='polling chooser'?encodeE(n.JUMPX,1):ad(n.JUMP,0,variant==='other body'?0:1),
      ad(n.LOADN,4,99), // 6, normally dead
      abc(n.GETGLOBAL,5,0,0),0,abc(n.MOVE,6,4,0),abc(n.CALL,5,2,1), // 7..10
      ad(n.FORNLOOP,2,-5), // 11 -> 7
      abc(n.GETGLOBAL,5,0,0),0,ad(n.LOADN,6,42), // 12..14
      variant==='polling exit'?encodeE(n.JUMPX,6):ad(n.JUMP,0,6), // 15 -> 22
      abc(n.RETURN,0,1,0),abc(n.RETURN,0,1,0),
      abc(n.GETGLOBAL,5,0,0),variant==='other exit lookup'?1:0,ad(n.LOADN,6,42), // 18..20
      ad(n.JUMP,0,0),abc(n.CALL,5,2,1),abc(n.RETURN,0,1,0),
    ]}));
    const input=module.prototypes[module.mainProtoId]!;
    const output=joinCopiedNumericPrepStepAdapters(input);
    if(variant!=='ordinary chooser'){
      expect(output).toBe(input);
      return;
    }
    expect(output.instructions.find(i=>i.pc===3)?.jumpTarget).toBe(12);
    expect(output.instructions.find(i=>i.pc===4)?.opcode).toBe(n.JUMP);
    expect(output.instructions.find(i=>i.pc===4)?.jumpTarget).toBe(7);
    expect(output.instructions.find(i=>i.pc===11)?.jumpTarget).toBe(4);
  });

it.each(['same captured prefix','capture by reference','different counter source','loop window overwritten',
  'two continuations','polling continuation','different lookup'] as const)(
  'shares only complete, identical prefixes of the first and stepped numeric body (%s)',variant=>{
    const n=Opcode, num={kind:'number' as const,value:10};
    const prefix=(alt:boolean)=>[
      ad(n.NEWCLOSURE,5,0),
      abc(n.CAPTURE,variant==='capture by reference'?1:0,4,0),
      abc(n.SUBRK,variant==='loop window overwritten'?4:6,1,variant==='different counter source'?0:4),
      abc(n.GETGLOBAL,7,0,0),alt&&variant==='different lookup'?2:0,
    ];
    const {module}=decode(proto({numParams:1,maxStackSize:10,constants:[...strings('print'),num,...strings('warn')],
      children:[proto({numUpvalues:1,instructions:[abc(n.GETUPVAL,0,0,0),abc(n.RETURN,0,2,0)]})],
      instructions:[
        ad(n.LOADN,2,3),ad(n.LOADN,3,1),ad(n.LOADN,4,1),
        ad(n.FORNPREP,2,15), ad(n.JUMPIFNOT,0,6),  // 3 -> 19, 4 -> 11
        ...prefix(false),
        variant==='polling continuation'?encodeE(n.JUMPX,5):ad(n.JUMP,0,variant==='two continuations'?6:5),
        ...prefix(true),
        abc(n.MOVE,8,6,0),abc(n.CALL,7,2,1),ad(n.FORNLOOP,2,-8),abc(n.RETURN,0,1,0),
      ]}));
    const input=module.prototypes[module.mainProtoId]!;
    const output=joinCopiedNumericCallBody(input,module.prototypes);
    if(variant!=='same captured prefix'){
      expect(output).toBe(input);
      return;
    }
    expect(output.instructions.find(i=>i.pc===3)?.jumpTarget).toBe(19);
    expect(output.instructions.find(i=>i.pc===4)?.opcode).toBe(n.JUMP);
    expect(output.instructions.find(i=>i.pc===4)?.jumpTarget).toBe(11);
    expect(output.instructions.find(i=>i.pc===18)?.jumpTarget).toBe(4);
  });

it.each(['exact replicas','different increment','observable adapter','no polling latch','different nil slot'] as const)(
  'joins the copied initial repeat prefix only when it keeps the same poll and counter (%s)',variant=>{
    const n=Opcode;
    const {module}=decode(proto({numParams:1, constants:[1,2].map(value=>({kind:'number',value})),instructions:[
      ad(n.LOADN,1,0),
      ad(n.JUMPIF,0,3), // 1 -> 5
      abc(n.ADDK,1,1,0),abc(n.LOADNIL,2,0,0),
      variant==='observable adapter'?encodeE(n.JUMPX,2):ad(n.JUMP,0,2), // 4 -> 7
      abc(n.ADDK,1,1,variant==='different increment'?1:0),
      abc(n.LOADNIL,variant==='different nil slot'?3:2,0,0),
      ad(n.LOADN,3,2),ad(n.JUMPIFLE,3,2),1, // 8 -> 11
      ad(variant==='no polling latch'?n.JUMP:n.JUMPBACK,0,-6),
      abc(n.RETURN,1,2,0),
    ]}));
    const input=module.prototypes[module.mainProtoId]!;
    const output=shareCopiedRepeatCounterEntry(input);
    if(variant!=='exact replicas'){
      expect(output).toBe(input);
      return;
    }
    expect(output.instructions.find(i=>i.pc===1)?.opcode).toBe(n.JUMP);
    expect(output.instructions.find(i=>i.pc===1)?.jumpTarget).toBe(5);
    expect(output.instructions.find(i=>i.pc===10)?.opcode).toBe(n.JUMPBACK);
    expect(output.instructions.find(i=>i.pc===10)?.jumpTarget).toBe(5);
  });

it.each(['same next instruction','different target','different exit value','poll on exit'] as const)(
  'keeps the numeric step and only bypasses an adjacent truth test with the same route (%s)',variant=>{
    const n=Opcode;
    const {module}=decode(proto({numParams:1,instructions:[
      ad(n.LOADN,2,1),ad(n.LOADN,3,1),ad(n.LOADN,4,0),
      ad(n.FORNPREP,2,4), // 3 -> 8
      ad(n.JUMPIFNOT,0,variant==='different target'?1:0),
      ad(n.FORNLOOP,2,-1), // 5 -> itself
      ad(n.LOADN,5,42),variant==='poll on exit'?encodeE(n.JUMPX,2):ad(n.JUMP,0,2),
      ad(n.LOADN,5,variant==='different exit value'?43:42),ad(n.JUMP,0,0),
      abc(n.RETURN,5,2,0),
    ]}));
    const input=module.prototypes[module.mainProtoId]!;
    const output=joinCopiedNumericPrepStepAdapters(input);
    if(variant!=='same next instruction'){
      expect(output).toBe(input);
      return;
    }
    expect(output.instructions.find(i=>i.pc===3)?.jumpTarget).toBe(6);
    expect(output.instructions.find(i=>i.pc===4)?.opcode).toBe(n.JUMP);
    expect(output.instructions.find(i=>i.pc===5)?.opcode).toBe(n.FORNLOOP);
    expect(output.instructions.find(i=>i.pc===5)?.jumpTarget).toBe(4);
  });

it.each(['same append','different table','different capture','polling adapter'] as const)(
  'reuses the copied append in a numeric loop without removing its effects (%s)',variant=>{
    const n=Opcode;
    const prefix=(alt:boolean)=>[
      abc(n.LENGTH,5,1,0),ad(n.LOADK,6,0),abc(n.ADD,5,5,6),
      ad(n.NEWCLOSURE,6,0),abc(n.CAPTURE,0,alt&&variant==='different capture'?3:4,0),
      abc(n.SETTABLE,6,alt&&variant==='different table'?0:1,5),
    ];
    const {module}=decode(proto({numParams:2,maxStackSize:8,constants:[{kind:'number',value:1}],
      children:[proto({numUpvalues:1,instructions:[abc(n.GETUPVAL,0,0,0),abc(n.RETURN,0,2,0)]})],
      instructions:[
        ad(n.LOADN,2,3),ad(n.LOADN,3,1),ad(n.LOADN,4,1),
        ad(n.FORNPREP,2,15),ad(n.JUMPIFNOT,0,7), // 3 -> 19, 4 -> 12
        ...prefix(false),
        variant==='polling adapter'?encodeE(n.JUMPX,6):ad(n.JUMP,0,6), // 11 -> 18
        ...prefix(true),
        ad(n.FORNLOOP,2,-7),abc(n.RETURN,1,2,0),
      ]}));
    const input=module.prototypes[module.mainProtoId]!;
    const output=joinCopiedNumericCallBody(input,module.prototypes);
    if(variant!=='same append'){
      expect(output).toBe(input);
      return;
    }
    expect(output.instructions.find(i=>i.pc===3)?.jumpTarget).toBe(19);
    expect(output.instructions.find(i=>i.pc===4)?.opcode).toBe(n.JUMP);
    expect(output.instructions.find(i=>i.pc===4)?.jumpTarget).toBe(12);
    expect(output.instructions.find(i=>i.pc===18)?.jumpTarget).toBe(4);
    expect(output.instructions.find(i=>i.pc===17)?.opcode).toBe(n.SETTABLE);
  });

it.each(['first numeric check', 'polling bridge', 'nonliteral bypass'] as const)(
  'splits a first numeric check without editing the real loop (%s)',variant=>{
    const n=Opcode;
    const {module}=decode(proto({numParams:1,constants:[{kind:'number',value:1}],instructions:[
      ad(n.LOADN,1,0), ad(n.JUMPIFNOT,0,5), abc(n.MOVE,4,0,0), // 1 -> 7
      abc(n.ADDK,1,1,0),ad(n.LOADN,3,3),ad(n.JUMP,0,2),abc(n.RETURN,0,1,0), // 5 -> 8
      variant==='nonliteral bypass'?abc(n.MOVE,3,0,0):ad(n.LOADN,3,3),
      ad(n.JUMPIFNOTLT,1,3),3,abc(n.MOVE,4,0,0), // 8 -> 12
      variant==='polling bridge'?encodeE(n.JUMPX,-9):ad(n.JUMP,0,-9), // 11 -> 3
      abc(n.RETURN,1,2,0),
    ]}));
    const input=module.prototypes[module.mainProtoId]!;
    const output=splitPeeledNumericLatch(input);
    if(variant!=='first numeric check'){
      expect(output).toBe(input);
      return;
    }
    expect(output.instructions.find(i=>i.pc===7)?.jumpTarget).toBe(13);
    expect(output.instructions.find(i=>i.pc===8)?.jumpTarget).toBe(12);
    expect(output.instructions.find(i=>i.pc===11)?.jumpTarget).toBe(3);
    expect(output.instructions.find(i=>i.pc===13)?.rawWord).toBe(input.instructions.find(i=>i.pc===7)?.rawWord);
    expect(output.instructions.find(i=>i.pc===16)?.rawWord).toBe(input.instructions.find(i=>i.pc===10)?.rawWord);
  });

it.each(['same comparison', 'different threshold', 'different taken destination', 'polling adapter'] as const)(
  'selects a single checked repeat header only with identical continuations (%s)',variant=>{
    const n=Opcode;
    const {module}=decode(proto({numParams:1,constants:[{kind:'number',value:1}],instructions:[
      ad(n.LOADN,1,0),ad(n.JUMPIFNOT,0,5), // 1 -> 7
      abc(n.ADDK,1,1,0),ad(n.LOADN,3,3),ad(n.JUMPIFLE,3,8),1, // 4 -> 13
      variant==='polling adapter'?encodeE(n.JUMPX,4):ad(n.JUMP,0,4), // 6 -> 11
      abc(n.ADDK,1,1,0),ad(n.LOADN,3,variant==='different threshold'?4:3),
      ad(n.JUMPIFLE,3,variant==='different taken destination'?4:3),1, // 9 -> 13
      ad(n.LOADN,2,0),ad(n.JUMP,0,1),ad(n.LOADN,2,1),
      ad(n.JUMPIF,2,1),ad(n.JUMPBACK,0,-9),abc(n.RETURN,1,2,0), // 15 -> 7
    ]}));
    const input=module.prototypes[module.mainProtoId]!;
    const output=shareCopiedRepeatCounterTest(input);
    if(variant!=='same comparison'){
      expect(output).toBe(input);
      return;
    }
    expect(output.instructions.find(i=>i.pc===1)?.opcode).toBe(n.JUMP);
    expect(output.instructions.find(i=>i.pc===1)?.jumpTarget).toBe(7);
    expect(output.instructions.find(i=>i.pc===15)?.opcode).toBe(n.JUMPBACK);
    expect(output.instructions.find(i=>i.pc===15)?.jumpTarget).toBe(7);
  });

it.each(['same checked body','different store','different threshold','different exit','extra poll'] as const)(
  'shares only equivalent repeat bodies with two matching checks and one poll (%s)',variant=>{
    const n=Opcode;
    const prefix=(initial:boolean)=>[
      abc(n.ADDK,1,1,0),abc(n.LENGTH,5,2,0),abc(n.ADDK,6,5,0),ad(n.LOADK,7,1),
      abc(n.SETTABLE,7,2,initial&&variant==='different store'?5:6),
    ];
    const {module}=decode(proto({numParams:1,maxStackSize:8,constants:[
      {kind:'number',value:1},{kind:'string',value:'r'},{kind:'number',value:2},{kind:'number',value:3},
    ],instructions:[
      ad(n.LOADN,1,0),ad(n.JUMPIF,0,12), // 1 -> 14
      ...prefix(true),ad(n.JUMPIFNOTLT,0,19),4, // 7 -> 27
      ad(n.JUMPXEQKN,1,variant==='different exit'?18:17),variant==='different threshold'?3:2, // 9 -> 27
      variant==='extra poll'?encodeE(n.JUMPX,13):ad(n.JUMP,0,13),abc(n.NOP,0,0,0),abc(n.NOP,0,0,0), // 11 -> 25
      ...prefix(false),ad(n.JUMPIFNOTLT,0,7),4, // 19 -> 27
      ad(n.JUMPXEQKN,1,5),2,ad(n.JUMP,0,1),abc(n.NOP,0,0,0), // 21 -> 27, 23 -> 25
      ad(n.JUMPBACK,0,-12),abc(n.NOP,0,0,0),abc(n.RETURN,1,2,0),abc(n.RETURN,0,1,0), // 25 -> 14
    ]}));
    const input=module.prototypes[module.mainProtoId]!;
    const output=shareRepeatBodyWithCopiedChecks(input);
    if(variant!=='same checked body'){expect(output).toBe(input);return;}
    expect(output.instructions.find(i=>i.pc===2)?.jumpTarget).toBe(14);
    expect(output.instructions.find(i=>i.pc===25)?.opcode).toBe(n.JUMPBACK);
    expect(output.instructions.find(i=>i.pc===25)?.jumpTarget).toBe(14);
  });

it.each(["same packet","different fast constant","different fallback","different arity","extra poll"] as const)(
 "joins identical typed FASTCALL bodies while preserving the native fallback and latch (%s)", variant=>{
  const n=Opcode;
  const {module}=decode(proto({numParams:1,maxStackSize:10,
   constants:[{kind:"number",value:1},...strings("rawequal"),importConst(["rawequal"]),
    {kind:"number",value:2},...strings("other"),importConst(["other"])],
   instructions:[
    ad(n.LOADN,2,3),ad(n.LOADN,3,1),ad(n.LOADN,4,1),ad(n.FORNPREP,2,20),ad(n.JUMPIF,0,9), // 3->24, 4->14
    abc(n.LOADB,8,0,0),abc(n.FASTCALL2K,51,8,4),0,ad(n.LOADK,9,0),
    ad(n.GETIMPORT,7,2),0x40100000,abc(n.CALL,7,3,2),abc(n.MOVE,6,7,0),
    ad(variant==="extra poll"?n.JUMPBACK:n.JUMP,0,9), // 13->23
    abc(n.LOADB,8,0,0),abc(n.FASTCALL2K,51,8,4),variant==="different fast constant"?3:0,
    ad(n.LOADK,9,variant==="different fast constant"?3:0),
    ad(n.GETIMPORT,7,variant==="different fallback"?5:2),variant==="different fallback"?0x40400000:0x40100000,
    abc(n.CALL,7,3,variant==="different arity"?3:2),abc(n.NOP,0,0,0),abc(n.MOVE,6,7,0),
    ad(n.FORNLOOP,2,-10),abc(n.RETURN,6,2,0), // 23->14
  ]}));
  const input=module.prototypes[module.mainProtoId]!;
  const output=joinCopiedNumericCallBody(input,module.prototypes);
  if(variant!=="same packet"){expect(output).toBe(input);return;}
  expect(output.instructions.find(i=>i.pc===4)).toMatchObject({opcode:n.JUMP,jumpTarget:14});
  expect(output.instructions.find(i=>i.pc===15)).toMatchObject({opcode:n.FASTCALL2K,jumpTarget:21});
  expect(output.instructions.find(i=>i.pc===23)).toMatchObject({opcode:n.FORNLOOP,jumpTarget:14});
  expect([...output.code.slice(5)]).toEqual([...input.code.slice(5)]);
 });

it.each(["identical index reads","different receiver","unrelated index","different builtin operand","poll"])(
 "joins matching numeric-index reads in the native FASTCALL2 packet (%s)",variant=>{
  const n=Opcode;
  const {module}=decode(proto({numParams:2,maxStackSize:10,
   constants:[...strings("table","insert"),importConst(["table","insert"])],
   instructions:[
    ad(n.LOADN,2,1),ad(n.LOADN,3,-1),ad(n.LOADN,4,3),ad(n.FORNPREP,2,20),ad(n.JUMPIFNOT,0,9),
    abc(n.GETTABLE,9,1,variant==="unrelated index"?6:4),abc(n.FASTCALL2,52,5,4),9,
    abc(n.MOVE,8,5),ad(n.GETIMPORT,7,2),0x80200400,abc(n.CALL,7,3,1),abc(n.NOP),
    ad(variant==="poll"?n.JUMPBACK:n.JUMP,0,9),
    abc(n.GETTABLE,9,variant==="different receiver"?0:1,variant==="unrelated index"?6:4),
    abc(n.FASTCALL2,52,5,4),variant==="different builtin operand"?6:9,
    abc(n.MOVE,8,5),ad(n.GETIMPORT,7,2),0x80200400,abc(n.CALL,7,3,1),abc(n.NOP),abc(n.NOP),
    ad(n.FORNLOOP,2,-10),abc(n.RETURN,5,2),
   ]}));
  const before=module.prototypes[module.mainProtoId]!;
  const after=joinCopiedNumericCallBody(before,module.prototypes);
  if(variant!=="identical index reads"){expect(after).toBe(before);return;}
  expect(after.instructions.find(i=>i.pc===4)).toMatchObject({opcode:n.JUMP,jumpTarget:14});
  expect([...after.code.slice(5)]).toEqual([...before.code.slice(5)]);
 });
