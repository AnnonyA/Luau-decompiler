import {expect,it} from "vitest";
import {normalizeControlFlow} from "../src/decode/NormalizeControlFlow.ts";
import {abc,ad,decode,Opcode,proto,strings} from "./helpers.ts";

it.each(["taken","skipped","live step","dynamic bound","string bound"] as const)(
  "only decides unmatched numeric prep edges with literal numeric inputs (%s)", variant=>{
    const last = variant==="live step" ? ad(Opcode.FORNLOOP,1,-2) : abc(Opcode.NOP,0);
    const first = variant==="dynamic bound" ? abc(Opcode.MOVE,1,0) :
      variant==="string bound" ? ad(Opcode.LOADK,1,0) : ad(Opcode.LOADN,1,variant==="skipped"?0:2);
    const {module}=decode(proto({maxStackSize:4,numParams:1,constants:strings("bad"),instructions:[
      first,ad(Opcode.LOADN,2,1),ad(Opcode.LOADN,3,1),ad(Opcode.FORNPREP,1,2),
      ad(Opcode.LOADN,0,77),last,abc(Opcode.RETURN,0,2),
    ]}));
    const program=normalizeControlFlow(module).prototypes[module.mainProtoId]!;
    const needsPrep = variant==="live step" || variant==="dynamic bound" || variant==="string bound";
    expect(program.instructions.some(i=>i.opcode===Opcode.FORNPREP)).toBe(needsPrep);
  },
);
