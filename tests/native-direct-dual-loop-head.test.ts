import {expect,it} from "vitest";
import {normalizeControlFlow} from "../src/decode/NormalizeControlFlow.ts";
import {abc,ad,decode,Opcode as O,proto} from "./helpers.ts";

it.each(["same", "different key", "inverted comparison", "extra poll"] as const)(
  "joins only a copied first trip with the same effects and real loop head (%s)", variant => {
    const module = decode(proto({numParams:4,maxStackSize:7,constants:[{kind:"number",value:1}],instructions:[
      ad(O.JUMPIF,0,7),                  // 0 -> 8, the real restart
      abc(O.MOVE,4,3),                   // 1, copied first trip
      abc(O.ADDK,5,3,0),
      abc(O.GETTABLE,6,1,variant==="different key"?3:2),
      ad(variant==="inverted comparison"?O.JUMPIFLE:O.JUMPIFNOTLE,5,12), 6, // 4 -> 17
      ad(variant==="extra poll"?O.JUMPBACK:O.JUMP,0,6),                  // 6 -> 13
      abc(O.NOP,0),
      abc(O.MOVE,4,3),                   // 8, repeated native prefix
      abc(O.ADDK,5,3,0),
      abc(O.GETTABLE,6,1,2),
      ad(O.JUMPIFNOTLE,5,5), 6,          // 11 -> 17
      abc(O.MOVE,3,5),
      ad(O.JUMPBACK,0,-7),               // 14 -> 8, real poll
      abc(O.NOP,0), abc(O.NOP,0),
      abc(O.RETURN,4,2),
    ]})).module;
    const p=normalizeControlFlow(module).prototypes[module.mainProtoId]!;
    const init=p.instructions.find(i=>(i.originalPc??i.pc)===0);
    if(variant==="same") expect(init?.opcode).not.toBe(O.JUMPIF);
    else expect(init?.opcode).toBe(O.JUMPIF);
    const latch=p.instructions.find(i=>i.opcode===O.JUMPBACK && (i.originalPc??i.pc)===14);
    const entry=p.instructions.find(i=>i.pc===latch?.jumpTarget);
    expect(entry?.originalPc??entry?.pc).toBe(8);
  },
);
