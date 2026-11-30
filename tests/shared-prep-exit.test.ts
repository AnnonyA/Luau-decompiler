import {expect,it} from "vitest";
import {normalizeControlFlow} from "../src/decode/NormalizeControlFlow.ts";
import {abc,ad,decode,Opcode,proto,strings} from "./helpers.ts";

it.each(["same","different argument","interrupt edge"] as const)(
  "only joins identical exit packets with the same final edge (%s)", variant => {
    const {module} = decode(proto({maxStackSize:7,numParams:2,constants:strings("print","body","tail","after","other"),
      instructions:[
        abc(Opcode.MOVE,2,0),ad(Opcode.LOADN,3,1),ad(Opcode.LOADN,4,1),ad(Opcode.FORNPREP,2,17),
        ad(Opcode.JUMPIFNOT,1,4),abc(Opcode.GETGLOBAL,5),0,ad(Opcode.LOADK,6,1),abc(Opcode.CALL,5,2,1),
        abc(Opcode.GETGLOBAL,5),0,ad(Opcode.LOADK,6,2),abc(Opcode.CALL,5,2,1),
        abc(Opcode.GETGLOBAL,5),0,ad(Opcode.LOADK,6,3),abc(Opcode.CALL,5,2,1),
        ad(Opcode.LOADN,2,43),abc(Opcode.LOADNIL,3),abc(Opcode.RETURN,2,3),
        ad(Opcode.FORNLOOP,2,-17),abc(Opcode.GETGLOBAL,5),0,
        ad(Opcode.LOADK,6,variant==="different argument"?4:2),abc(Opcode.CALL,5,2,1),
        ad(variant==="interrupt edge"?Opcode.JUMPBACK:Opcode.JUMP,0,-13),
      ]}));
    const actual=normalizeControlFlow(module).prototypes[module.mainProtoId]!.instructions;
    expect(actual.filter(i=>i.opcode===Opcode.LOADK && (i.d===2 || i.d===4)))
      .toHaveLength(variant==="same"?1:2);
    expect(actual.some(i=>i.opcode===Opcode.JUMPBACK)).toBe(variant==="interrupt edge");
  },
);
