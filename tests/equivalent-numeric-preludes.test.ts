import { expect, it } from "vitest";
import { joinEquivalentNumericPreludes } from "../src/decode/EquivalentNumericPreludes.ts";
import { encodeE } from "../src/decode/Opcode.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";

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
