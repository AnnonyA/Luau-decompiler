import { expect, it } from "vitest";
import { joinEquivalentNumericPreludes } from "../src/decode/EquivalentNumericPreludes.ts";
import { decodeBytecode } from "../src/decode/Decoder.ts";
import { writeBytecode } from "../src/decode/BytecodeWriter.ts";
import { encodeE } from "../src/decode/Opcode.ts";
import { abc, ad, decode, Opcode, proto, strings, importConst } from "./helpers.ts";

it.each(["same trace", "scratch read", "different lookup", "extra lookup", "poll in entry", "captured scratch"] as const)(
  "reuses the loop entry only after matching its complete trace (%s)", variant => {
    const n=Opcode;
    const {module}=decode(proto({numParams:2,maxStackSize:9,
      children:variant==="captured scratch"?[
        proto({numUpvalues:1,instructions:[abc(n.GETUPVAL,0,0,0),abc(n.RETURN,0,2,0)]}),
      ]:[],instructions:[
      ad(n.LOADN,2,3),ad(n.LOADN,3,1),ad(n.LOADN,4,1),
      ad(n.FORNPREP,2,10),ad(n.JUMPIFNOT,0,4), // 3 -> 14, 4 -> 9
      abc(n.GETTABLE,6,1,4),ad(n.LOADN,7,1),
      variant==="poll in entry"?encodeE(n.JUMPX,4):ad(n.JUMP,0,4), // 7 -> 12
      abc(n.NOP,0,0,0),
      abc(n.GETTABLE,6,1,variant==="different lookup"?3:4),
      variant==="extra lookup"?abc(n.GETTABLE,7,1,4):ad(n.LOADN,7,2),
      ad(n.JUMP,0,0),
      variant==="scratch read"?abc(n.MOVE,8,7,0):abc(n.MOVE,7,6,0),
      ad(n.FORNLOOP,2,-5), // 13 -> 9
      ...(variant==="captured scratch"
        ? [ad(n.NEWCLOSURE,8,0),abc(n.CAPTURE,1,7,0),abc(n.CLOSEUPVALS,7,0,0),abc(n.RETURN,8,2,0)]
        : [abc(n.RETURN,variant==="scratch read"?8:6,2,0)]),
    ]}));
    const input=module.prototypes[module.mainProtoId]!;
    const output=joinEquivalentNumericPreludes(input);
    if(variant!=="same trace") {expect(output).toBe(input);return;}
    expect(output.instructions.find(i=>i.pc===4)?.opcode).toBe(n.JUMP);
    expect(output.instructions.find(i=>i.pc===4)?.jumpTarget).toBe(9);
    expect(output.instructions.find(i=>i.pc===9)?.opcode).toBe(n.GETTABLE);
    expect(output.instructions.find(i=>i.pc===13)?.jumpTarget).toBe(9);
  });

it.each(["same imported name", "different imported name", "poll on backward route",
  "cycle in prelude", "observable scratch"] as const)(
  "follows a backward ordinary adapter only when all effects agree (%s)", variant=>{
    const n=Opcode, different=variant==="different imported name", observed=variant==="observable scratch";
    const {module}=decode(proto({numParams:1,maxStackSize:9,
      constants:[...strings("print","warn"),importConst(["print"]),importConst(["warn"])],
      instructions:[
        ad(n.LOADN,2,3),ad(n.LOADN,3,1),ad(n.LOADN,4,1),ad(n.FORNPREP,2,12),ad(n.JUMPIFNOT,0,5), // 3->16, 4->10
        ad(n.GETIMPORT,6,2),0x40000000,ad(n.LOADN,7,1),ad(n.JUMP,0,5), // 8->14
        ad(n.JUMP,0,variant==="cycle in prelude"?0:4), // 9->14 (or 9->10 cycle)
        ad(n.GETIMPORT,6,different?3:2),different?0x40100000:0x40000000,ad(n.LOADN,7,2),
        variant==="poll on backward route"?encodeE(n.JUMPX,-5):ad(n.JUMP,0,-5), // 13->9
        observed?abc(n.MOVE,8,7,0):abc(n.MOVE,7,6,0),
        ad(n.FORNLOOP,2,-6),abc(n.RETURN,observed?8:6,2,0), // 15->10
      ]}));
    const input=module.prototypes[module.mainProtoId]!;
    const output=joinEquivalentNumericPreludes(input);
    if(variant!=="same imported name"){ expect(output).toBe(input); return; }
    expect(output.instructions.find(i=>i.pc===4)?.opcode).toBe(n.JUMP);
    expect(output.instructions.find(i=>i.pc===4)?.jumpTarget).toBe(10);
    expect(output.instructions.find(i=>i.pc===13)?.jumpTarget).toBe(9);
    expect(output.instructions.find(i=>i.pc===15)?.jumpTarget).toBe(10);
  });

it.each(["same numeric condition", "different threshold", "extra poll", "possibly metamethod"] as const)(
  "pairs only path-feasible outcomes of the same native counter comparison (%s)", variant=>{
    const n=Opcode, lhs=variant==="possibly metamethod"?1:4;
    const {module}=decode(proto({numParams:2,maxStackSize:9,instructions:[
      ad(n.LOADN,2,3),ad(n.LOADN,3,1),ad(n.LOADN,4,1),ad(n.FORNPREP,2,16),ad(n.JUMPIFNOT,0,6), // 3->20, 4->11
      ad(n.LOADN,7,2),ad(n.JUMPIFNOTLT,lhs,3),7, // 6->10
      ad(n.LOADN,6,1),ad(n.JUMP,0,8), // 9->18
      variant==="extra poll"?encodeE(n.JUMPX,5):ad(n.JUMP,0,5), // 10->16
      ad(n.LOADN,7,variant==="different threshold"?3:2),ad(n.JUMPIFNOTLT,lhs,3),7, // 12->16
      ad(n.LOADN,6,1),ad(n.JUMP,0,2),ad(n.LOADN,6,0),ad(n.JUMP,0,0),
      abc(n.MOVE,8,6,0),ad(n.FORNLOOP,2,-9),abc(n.RETURN,8,2,0), // 19->11
    ]}));
    const input=module.prototypes[module.mainProtoId]!;
    const output=joinEquivalentNumericPreludes(input);
    if(variant!=="same numeric condition"){expect(output).toBe(input);return;}
    expect(output.instructions.find(i=>i.pc===4)?.opcode).toBe(n.JUMP);
    expect(output.instructions.find(i=>i.pc===4)?.jumpTarget).toBe(11);
    expect(output.instructions.find(i=>i.pc===19)?.jumpTarget).toBe(11);
  });

it.each(["same repeat prelude", "different length operand", "extra poll in body", "scratch returned"] as const)(
  "checks repeat entry effects while leaving the native poll in place (%s)", variant=>{
    const n=Opcode, observed=variant==="scratch returned";
    const {module}=decode(proto({numParams:1,maxStackSize:9,instructions:[
      ad(n.LOADN,1,0),ad(n.JUMPIFNOT,0,6), // 1 -> 8
      ad(n.LOADN,3,1),abc(n.ADD,1,1,3),abc(n.LENGTH,6,2,0),ad(n.LOADN,7,1),
      variant==="extra poll in body"?encodeE(n.JUMPX,7):ad(n.JUMP,0,7),abc(n.NOP,0,0,0),
      ad(n.LOADN,3,1),abc(n.ADD,1,1,3),abc(n.LENGTH,6,variant==="different length operand"?0:2,0),ad(n.LOADN,7,2),
      ad(n.JUMP,0,1),abc(n.NOP,0,0,0), // 12 -> 14
      observed?abc(n.MOVE,8,7,0):abc(n.MOVE,7,6,0),
      ad(n.LOADN,4,3),ad(n.JUMPIFLE,4,2),1,ad(n.JUMPBACK,0,-11),abc(n.RETURN,observed?8:1,2,0),
    ]}));
    const input=module.prototypes[module.mainProtoId]!;
    const output=joinEquivalentNumericPreludes(input);
    if(variant!=="same repeat prelude"){expect(output).toBe(input);return;}
    expect(output.instructions.find(i=>i.pc===1)?.opcode).toBe(n.JUMP);
    expect(output.instructions.find(i=>i.pc===1)?.jumpTarget).toBe(8);
    expect(output.instructions.find(i=>i.pc===18)?.opcode).toBe(n.JUMPBACK);
    expect(output.instructions.find(i=>i.pc===18)?.jumpTarget).toBe(8);
  });

it.each(["first reference read", "later reference read", "different receiver"] as const)(
  "allows an initial reference snapshot but never reuses one after an effect (%s)", variant=>{
    const n=Opcode, leading=()=>variant==="later reference read"?abc(n.GETTABLE,8,5,4):abc(n.NOP,0,0,0);
    const {module}=decode(proto({numParams:6,maxStackSize:9,
      children:[proto({numUpvalues:2,instructions:[abc(n.GETUPVAL,0,0,0),abc(n.RETURN,0,2,0)]})],
      instructions:[
        ad(n.LOADN,2,3),ad(n.LOADN,3,1),ad(n.LOADN,4,1),ad(n.FORNPREP,2,12),ad(n.JUMPIFNOT,0,5),
        leading(),abc(n.GETTABLE,6,1,4),ad(n.LOADN,7,1),ad(n.JUMP,0,5),abc(n.NOP,0,0,0),
        leading(),abc(n.GETTABLE,6,variant==="different receiver"?0:1,4),ad(n.LOADN,7,2),ad(n.JUMP,0,0),
        abc(n.MOVE,7,6,0),ad(n.FORNLOOP,2,-6),ad(n.NEWCLOSURE,8,0),
        abc(n.CAPTURE,1,0,0),abc(n.CAPTURE,1,1,0),abc(n.CLOSEUPVALS,0,0,0),abc(n.RETURN,6,2,0),
      ]}));
    const input=module.prototypes[module.mainProtoId]!;
    const output=joinEquivalentNumericPreludes(input);
    if(variant!=="first reference read"){expect(output).toBe(input);return;}
    expect(output.instructions.find(i=>i.pc===4)?.opcode).toBe(n.JUMP);
    expect(output.instructions.find(i=>i.pc===4)?.jumpTarget).toBe(10);
    expect(output.instructions.find(i=>i.pc===15)?.jumpTarget).toBe(10);
  });

it("preserves the open result and its consumer at the identical numeric-loop frontier",()=>{
 const n=Opcode;
 const {module}=decode(proto({numParams:2,maxStackSize:9,instructions:[
  ad(n.LOADN,2,3),ad(n.LOADN,3,1),ad(n.LOADN,4,1),
  abc(n.NEWTABLE,7,0,0),0,
  ad(n.FORNPREP,2,11),ad(n.JUMPIF,0,3), // 5->17, 6->10
  abc(n.MOVE,5,1,0),ad(n.LOADN,6,3),ad(n.JUMP,0,3), // 9->13
  abc(n.MOVE,5,1,0),ad(n.LOADN,6,3),ad(n.JUMP,0,0),
  abc(n.CALL,5,2,0),abc(n.SETLIST,7,5,0),1,
  ad(n.FORNLOOP,2,-7),abc(n.RETURN,7,2,0), // 16->10
 ]}));
 const input=module.prototypes[module.mainProtoId]!;
 const output=joinEquivalentNumericPreludes(input);
 expect(output.instructions.find(i=>i.pc===6)).toMatchObject({opcode:n.JUMP,jumpTarget:10});
 expect(output.instructions.find(i=>i.pc===13)?.call?.resultCount).toBe("multret");
 expect([...output.code.slice(13)]).toEqual([...input.code.slice(13)]);
});

it.each(["private scratch", "fast argument", "open fast argument", "unknown builtin", "later read"] as const)(
 "keeps both protected call paths when proving entry scratch dead (%s)", variant=>{
  const n=Opcode;
  const fixture=proto({numParams:2,maxStackSize:10,constants:strings("pcall"),instructions:[
   ad(n.LOADN,2,3),ad(n.LOADN,3,1),ad(n.LOADN,4,1),
   abc(n.NEWTABLE,8,0,0),0,
   ad(n.FORNPREP,2,15),ad(n.JUMPIF,0,4), // 5->21; 6->11
   abc(n.MOVE,6,1,0),ad(n.LOADN,9,1),ad(n.JUMP,0,3),abc(n.NOP,0,0,0), // 9->13
   abc(n.MOVE,6,1,0),ad(n.LOADN,9,2),
   abc(n.FASTPCALL,variant==="unknown builtin"?2:0,1,2), // 13->17
   abc(n.GETGLOBAL,5,0,0),0,
   abc(n.CALL,5,variant==="fast argument"?5:variant==="open fast argument"?0:2,0),
   abc(n.NOP,0,0,0),abc(n.SETLIST,8,5,0),1,
   ad(n.FORNLOOP,2,-10), // 20->11
   abc(n.RETURN,variant==="later read"?9:8,2,0),
  ]});
  const {module}=decodeBytecode(writeBytecode(fixture,{version:14,typesVersion:1}),{opcodeEncoding:"official"});
  const input=module.prototypes[module.mainProtoId]!;
  const output=joinEquivalentNumericPreludes(input);
  if(variant!=="private scratch"){expect(output).toBe(input);return;}
  expect(output.instructions.find(i=>i.pc===6)).toMatchObject({opcode:n.JUMP,jumpTarget:11});
  expect([...output.code.slice(13)]).toEqual([...input.code.slice(13)]);
 });

const guardedProductFixture=(variant:string,opens=false)=>{
 const n=Opcode,scratch=variant==="fixed fast argument"?7:9;
 return decode(proto({numParams:2,maxStackSize:10,
  constants:[{kind:"number",value:2},{kind:"number",value:3},...strings("table","insert"),importConst(["table","insert"])],
  instructions:[
   ad(n.LOADN,2,3),ad(n.LOADN,3,1),ad(n.LOADN,4,1),ad(n.FORNPREP,2,14),ad(n.JUMPIF,0,7), // 3->18, 4->12
   abc(n.MULK,scratch,4,variant==="different product"?1:0),abc(n.MOVE,6,scratch),
   ad(n.JUMPXEQKN,4,9),variant==="different continue"?0x80000000:0, // 7->17
   abc(n.MOVE,7,6),ad(n.JUMP,0,6),abc(n.NOP), // 10->17
   abc(n.MULK,6,4,0),ad(n.JUMPXEQKN,4,3),0, // 13->17
   ad(variant==="extra poll"?n.JUMPBACK:n.JUMP,0,-7),abc(n.NOP), // 15->9
   ad(n.FORNLOOP,2,-6), // 17->12
   ...(opens?[
    abc(n.MOVE,8,1),abc(n.CALL,8,1,variant==="fixed producer"?2:0),
    abc(n.FASTCALL,52,0,2), // 20->24, after real fallback CALL 23
    variant==="different fallback"?abc(n.GETGLOBAL,6):ad(n.GETIMPORT,6,4),
    variant==="different fallback"?2:0x80200c00,
    abc(n.CALL,6,0,1),
   ]:[]),
   abc(n.RETURN,variant==="scratch read"?scratch:6,2),
  ],
 })).module;
};

it.each(["same product","different product","different continue","extra poll","scratch read"] as const)(
 "unifies a multiply/copy only across both of its original continuations (%s)",variant=>{
  const module=guardedProductFixture(variant),input=module.prototypes[module.mainProtoId]!;
  const output=joinEquivalentNumericPreludes(input);
  if(variant!=="same product"){expect(output).toBe(input);return;}
  expect(output.instructions.find(i=>i.pc===4)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:12});
  expect([...output.code.slice(5)]).toEqual([...input.code.slice(5)]);
 },
);

it.each(["owned open pack","fixed fast argument","fixed producer","different fallback"] as const)(
 "checks the exact open fast/fallback window before dropping entry scratch (%s)",variant=>{
  const module=guardedProductFixture(variant,true),input=module.prototypes[module.mainProtoId]!;
  const output=joinEquivalentNumericPreludes(input);
  if(variant!=="owned open pack"){expect(output).toBe(input);return;}
  expect(output.instructions.find(i=>i.pc===4)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:12});
  expect([...output.code.slice(5)]).toEqual([...input.code.slice(5)]);
 },
);
