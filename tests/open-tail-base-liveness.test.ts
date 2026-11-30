import {expect,it} from "vitest";
import {normalizeControlFlow} from "../src/decode/NormalizeControlFlow.ts";
import {abc,ad,decode,Opcode,proto} from "./helpers.ts";

it.each(["same base","different base","closed result"] as const)(
  "only meets complete top-bounded packs at a common frame base (%s)", variant=>{
    const second=variant==="different base"?4:3;
    const {module}=decode(proto({numParams:3,maxStackSize:10,instructions:[
      ad(Opcode.LOADN,9,71),ad(Opcode.JUMPIFNOT,0,3),
      abc(Opcode.MOVE,3,1),abc(Opcode.CALL,3,1,0),ad(Opcode.JUMP,0,2),
      abc(Opcode.MOVE,second,2),abc(Opcode.CALL,second,1,variant==="closed result"?2:0),
      abc(Opcode.RETURN,3,0),
    ]}));
    const code=normalizeControlFlow(module).prototypes[module.mainProtoId]!.instructions;
    expect(code.some(i=>i.opcode===Opcode.LOADN && i.a===9)).toBe(variant!=="same base");
    expect(code.filter(i=>i.opcode===Opcode.CALL)).toHaveLength(2);
    expect(code.some(i=>i.opcode===Opcode.RETURN)).toBe(true);
    expect(code.filter(i=>i.opcode===Opcode.RETURN).every(i=>i.b===0)).toBe(true);
  },
);
