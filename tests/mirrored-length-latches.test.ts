import { expect, it } from "vitest";
import { shareMirroredLengthLatch } from "../src/decode/MirroredLengthLatch.ts";
import { shareEquivalentLengthEntry } from "../src/decode/EquivalentCapturedRepeatEntries.ts";
import { abc, ad, decode, Opcode as O, proto } from "./helpers.ts";

it.each(["equivalent", "different operand", "different exit", "no native poll"] as const)(
  "shares only the exact length observation and preserves the physical poll: %s", mode => {
    const {module}=decode(proto({numParams:3,maxStackSize:6,instructions:[
      ad(O.JUMPIF,0,8),                               // 0 -> 9
      abc(O.LENGTH,3,1,0),                            // 1
      ad(O.JUMP,0,0),                                 // 2 -> 3
      ad(O.JUMPIFNOTLE,2,mode === "different exit" ? 10 : 9),3, // 3 ->13
      ad(O.JUMP,0,1),                                 // 5 ->7
      abc(O.NOP,0,0,0),                               // 6
      ad(mode === "no native poll" ? O.JUMP : O.JUMPBACK,0,1), // 7 ->9
      abc(O.NOP,0,0,0),                               // 8
      abc(O.LENGTH,3,mode === "different operand" ? 2 : 1,0), // 9
      ad(O.JUMPIFNOTLE,2,2),3,                         // 10 ->13
      ad(O.JUMP,0,-6),                                // 12 ->7
      abc(O.RETURN,3,2,0),abc(O.RETURN,0,1,0),        // 13,14
    ]}));
    const p=module.prototypes[module.mainProtoId]!;
    const q=shareMirroredLengthLatch(p);
    if(mode!=="equivalent") expect(q).toBe(p);
    else {
      expect(q.instructions.find(i=>i.pc===1)?.opcode).toBe(O.JUMP);
      expect(q.instructions.find(i=>i.pc===1)?.jumpTarget).toBe(9);
      expect(q.instructions.find(i=>i.pc===7)?.rawWord).toBe(p.instructions.find(i=>i.pc===7)?.rawWord);
    }
  });

it.each(["equivalent", "different length source", "different outcome", "observable scratch"] as const)(
  "joins both copied length-entry outcomes only with the same ordered observations: %s", mode => {
    const {module}=decode(proto({numParams:3,maxStackSize:6,instructions:[
      ad(O.JUMPIF,0,6),                               // 0 ->7
      abc(O.LENGTH,4,mode === "different length source" ? 2 : 1,0), // 1
      abc(O.MOVE,3,4,0),                              // 2
      ad(O.JUMPIFNOTLE,2,7),3,                         // 3 ->11
      ad(O.JUMP,0,7),                                 // 5 ->13
      abc(O.NOP,0,0,0),                               // 6
      abc(O.LENGTH,3,1,0),                            // 7
      ad(O.JUMPIFNOTLE,2,mode === "different outcome" ? 4 : 2),3, // 8 ->11
      ad(O.JUMP,0,2),                                 // 10 ->13
      abc(O.RETURN,mode === "observable scratch" ? 4 : 3,2,0), // 11
      abc(O.NOP,0,0,0),                               // 12
      ad(O.JUMPBACK,0,-7),                            // 13 ->7
    ]}));
    const p=module.prototypes[module.mainProtoId]!;
    const q=shareEquivalentLengthEntry(p);
    if(mode!=="equivalent") expect(q).toBe(p);
    else {
      expect(q.instructions[0]?.opcode).toBe(O.JUMP);
      expect(q.instructions[0]?.jumpTarget).toBe(7);
      expect(q.code.slice(1)).toEqual(p.code.slice(1));
    }
  });
