import {expect,it} from "vitest";
import {rejoinRepeatedFirstTrip} from "../src/decode/RepeatedFirstTrip.ts";
import {abc, ad, decode, Opcode, proto, ret} from "./helpers.ts";

it.each(["same update", "different increment", "live scratch", "extra poll"] as const)(
  "joins a repeated first-trip prefix only when effects, values and polling agree (%s)", variant => {
    const {module} = decode(proto({numParams:1, instructions:[
      ad(Opcode.LOADN,2,0),              // 0 counter
      ad(Opcode.JUMPIF,0,6),             // 1 enters real first trip at 8
      ad(Opcode.LOADN,3,variant==="different increment"?2:1),
      abc(Opcode.ADD,4,2,3),             // 3 copy evaluates same add in scratch
      abc(Opcode.MOVE,2,4),
      ad(Opcode.LOADN,3,5),
      ad(variant==="extra poll"?Opcode.JUMPBACK:Opcode.JUMP,0,4), // 6 join at 11
      ret(),
      ad(Opcode.LOADN,3,1),              // 8 original repeat header
      abc(Opcode.ADD,2,2,3),
      ad(Opcode.LOADN,3,5),
      ad(Opcode.JUMPIFEQ,2,3),3,         // 11 ordered exit or continuation
      ad(Opcode.JUMPBACK,0,-6),          // 13 live poll to 8
      ret(),
      abc(Opcode.RETURN,variant==="live scratch"?4:2,2,0),
    ]}));
    const original=module.prototypes[module.mainProtoId]!;
    const out=rejoinRepeatedFirstTrip(original), changed=variant==="same update";
    expect(out===original).toBe(!changed);
    expect(out.instructions.find(i=>i.pc===1)?.opcode).toBe(changed?Opcode.JUMP:Opcode.JUMPIF);
    expect(out.instructions.find(i=>i.pc===13)?.opcode).toBe(Opcode.JUMPBACK);
    expect(out.instructions.find(i=>i.pc===13)?.jumpTarget).toBe(8);
  });
