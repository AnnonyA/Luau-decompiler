import {expect,it} from "vitest";
import {rejoinCopiedTableLatch} from "../src/decode/CopiedTableLatch.ts";
import {Opcode} from "../src/decode/Opcode.ts";
import {abc,ad,decode,proto} from "./helpers.ts";

it.each(["identical","different key","different direction","poll adapter"] as const)(
  "keeps one real lookup per trip and retains divergent native routes (%s)", variant=>{
    const n=Opcode;
    const p=decode(proto({numParams:4,maxStackSize:6,instructions:[
      ad(n.JUMPIF,0,7),                    // 0 -> actual repeated test
      abc(n.GETTABLE,4,1,variant==="different key"?3:2),
      ad(variant==="different direction"?n.JUMPIFNOT:n.JUMPIF,4,2), // -> 5
      ad(variant==="poll adapter"?n.JUMPBACK:n.JUMP,0,6),            // -> 10
      abc(n.NOP,0),
      abc(n.MOVE,2,3),
      ad(n.JUMPBACK,0,1),                  // 6 -> 8, preserve poll
      abc(n.NOP,0),
      abc(n.GETTABLE,4,1,2),
      ad(n.JUMPIF,4,-5),                   // 9 -> 5
      abc(n.RETURN,4,2),
    ]})).module.prototypes[0]!;
    const r=rejoinCopiedTableLatch(p);
    expect(r.instructions[0]?.opcode).toBe(variant==="identical"?n.JUMP:n.JUMPIF);
    expect(r.instructions.find(i=>i.pc===6)).toMatchObject({opcode:n.JUMPBACK,jumpTarget:8});
    expect(r.instructions.find(i=>i.pc===8)).toMatchObject({opcode:n.GETTABLE,a:4,b:1,c:2});
  });
