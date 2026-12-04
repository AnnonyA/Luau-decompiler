import {expect,it} from "vitest";
import {normalizeControlFlow} from "../src/decode/NormalizeControlFlow.ts";
import {abc,ad,decode,Opcode,proto,ret} from "./helpers.ts";

it.each(["same packet","different method","different arity","extra poll"] as const)(
  "only shares the identical fixed method packet at a loop entrance (%s)", variant=>{
    const {module}=decode(proto({numParams:2,maxStackSize:6,
      constants:[{kind:"string",value:"take"},{kind:"string",value:"other"}],
      instructions:[
        ad(Opcode.LOADN,2,0),
        ad(Opcode.JUMPIF,0,6),              // 1: polling header at 8
        abc(Opcode.NAMECALL,3,1), variant==="different method"?1:0,
        abc(Opcode.CALL,3,variant==="different arity"?3:2,2),
        ad(variant==="extra poll"?Opcode.JUMPBACK:Opcode.JUMP,0,5), // 5: shared branch at 11
        ret(), ret(),
        abc(Opcode.NAMECALL,3,1),0,         // 8: original loop header
        abc(Opcode.CALL,3,2,2),
        ad(Opcode.JUMPIFNOT,3,2),           // 11: stop at 14
        ad(Opcode.LOADN,2,9),
        ad(Opcode.JUMPBACK,0,-6),           // 13: live poll to 8
        abc(Opcode.RETURN,2,2,0),
      ],
    }));
    const out=normalizeControlFlow(module).prototypes[module.mainProtoId]!;
    const methodCalls=out.instructions.filter(i=>i.opcode===Opcode.NAMECALL);
    expect(methodCalls).toHaveLength(variant==="same packet"?1:2);
    const header=methodCalls.find(i=>(i.originalPc??i.pc)===8);
    expect(out.instructions.some(i=>i.opcode===Opcode.JUMPBACK && i.jumpTarget===header?.pc)).toBe(true);
  });
