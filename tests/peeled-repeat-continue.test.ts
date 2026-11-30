import {expect,it} from "vitest";
import {normalizeControlFlow} from "../src/decode/NormalizeControlFlow.ts";
import {abc,ad,decode,Opcode,proto} from "./helpers.ts";

it.each(["same","different constant","different polarity","different update"] as const)(
  "links only identical peeled update and continue routes (%s)",variant=>{
    const {module}=decode(proto({maxStackSize:5,numParams:1,constants:[
      {kind:"number",value:1},{kind:"number",value:2},{kind:"string",value:"print"},
      {kind:"number",value:3},
    ],instructions:[
      ad(Opcode.LOADN,1,0),abc(Opcode.ADDK,1,1,0),ad(Opcode.JUMPXEQKN,1,6),1,
      abc(Opcode.GETGLOBAL,2),2,abc(Opcode.MOVE,3,1),abc(Opcode.CALL,2,2,1),abc(Opcode.NOP,0),
      ad(Opcode.JUMPIFLE,0,5),1,abc(variant==="different update"?Opcode.SUBK:Opcode.ADDK,1,1,0),
      ad(Opcode.JUMPXEQKN,1,-4),variant==="different constant"?3:variant==="different polarity"?0x80000001:1,
      ad(Opcode.JUMP,0,-11),abc(Opcode.LOADNIL,2),abc(Opcode.RETURN,1,3),
    ]}));
    const result=normalizeControlFlow(module).prototypes[module.mainProtoId]!;
    expect(result.instructions.filter(i=>i.opcode===Opcode.JUMPXEQKN)).toHaveLength(variant==="same"?1:2);
  },
);
