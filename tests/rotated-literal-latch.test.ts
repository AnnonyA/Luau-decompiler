import {expect,it} from "vitest";
import {normalizeControlFlow} from "../src/decode/NormalizeControlFlow.ts";
import {abc,ad,decode,Opcode,proto} from "./helpers.ts";

it.each(["known first trip", "different destination", "bound observed"] as const)(
  "only bypasses the first comparison on an edge that reaches the same body (%s)", variant => {
    const readBound = variant === "bound observed";
    const printArg = readBound ? [abc(Opcode.MOVE,3,2)] : [];
    const {module} = decode(proto({numParams:1,maxStackSize:4,constants:[
      {kind:"number",value:1},{kind:"string",value:"print"},
      {kind:"number",value:variant === "different destination" ? 0 : 3},
    ],instructions:[
      ad(Opcode.LOADN,1,0),ad(Opcode.JUMPIF,0,1),ad(Opcode.JUMP,0,1),ad(Opcode.JUMP,0,6+printArg.length),
      abc(Opcode.ADDK,1,1,0),...printArg,abc(Opcode.GETGLOBAL,2),1,
      readBound ? abc(Opcode.NOP,0) : abc(Opcode.MOVE,3,1),abc(Opcode.CALL,2,2,1),
      ad(Opcode.JUMPBACK,0,0),ad(Opcode.LOADK,2,2),ad(Opcode.JUMPIFLT,1,-8-printArg.length),2,
      abc(Opcode.RETURN,1,2),
    ]}));
    const code = normalizeControlFlow(module).prototypes[module.mainProtoId]!.instructions;
    const edge = code.find(i=>i.originalPc===1)!;
    const head = code.find(i=>i.pc===edge.jumpTarget);
    expect(head?.opcode===Opcode.ADDK).toBe(variant==="known first trip");
    expect(code.filter(i=>i.opcode===Opcode.JUMPBACK)).toHaveLength(1);
  },
);
