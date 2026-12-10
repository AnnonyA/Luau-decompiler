import { expect, it } from "vitest";
import { sharePeeledNumericTripEntry } from "../src/decode/PeeledNumericTripEntry.ts";
import { shareEquivalentNumericRepeatGates } from "../src/decode/EquivalentCapturedRepeatEntries.ts";
import { abc, ad, decode, Opcode as O, proto } from "./helpers.ts";

it.each(["equivalent", "different factor", "different guard", "different continuation"] as const)(
  "shares a peeled numeric header without moving its native step: %s", mode => {
    const {module}=decode(proto({maxStackSize:8,instructions:[
      ad(O.LOADN,1,3),ad(O.LOADN,2,1),ad(O.LOADN,3,1),
      ad(O.FORNPREP,1,15),                            // 3 -> 19
      ad(O.LOADN,4,2),abc(O.MUL,5,3,4),abc(O.MOVE,6,2,0), // 4..6
      ad(O.LOADN,7,2),ad(O.JUMPIFNOT,6,2),             // 8 -> 11
      ad(O.JUMP,0,2),abc(O.NOP,0,0,0),ad(O.LOADN,7,2), // 9..11
      ad(O.FORNLOOP,1,1),ad(O.JUMP,0,5),              // 12 ->14; 13 ->19
      ad(O.LOADN,4,mode === "different factor" ? 3 : 2),abc(O.MUL,5,3,4),abc(O.MOVE,6,2,0), // 14..16
      ad(O.JUMPIFNOT,mode === "different guard" ? 5 : 6,-10), // 17 -> 8
      ad(O.JUMP,0,mode === "different continuation" ? -11 : -12), // 18 -> 7
      abc(O.RETURN,5,2,0),
    ]}));
    const before=module.prototypes[module.mainProtoId]!;
    const after=sharePeeledNumericTripEntry(before);
    if(mode!=="equivalent") expect(after).toBe(before);
    else {
      expect(after.instructions[4]?.opcode).toBe(O.JUMP);
      expect(after.instructions[4]?.jumpTarget).toBe(14);
      expect(after.code.slice(5)).toEqual(before.code.slice(5));
    }
  });

it.each(["equivalent", "different writes", "different exits", "ordinary rather than native poll"] as const)(
  "requires both identical numeric continuations before sharing the repeat entry: %s", mode => {
    const {module}=decode(proto({numParams:2,maxStackSize:6,instructions:[
      ad(O.JUMPIF,0,6),                               // 0 ->7
      ad(O.LOADN,2,mode === "different writes" ? 2 : 1),
      abc(O.ADD,1,1,2),ad(O.LOADN,3,2),
      ad(O.JUMPIFEQ,1,8),3,                           // 4 ->13
      ad(O.JUMP,0,7),                                 // 6 ->14
      ad(O.LOADN,2,1),abc(O.ADD,1,1,2),ad(O.LOADN,3,2), // 7..9
      ad(O.JUMPIFEQ,1,mode === "different exits" ? 3 : 2),3, // 10 ->13
      ad(O.JUMP,0,1),                                 // 12 ->14
      ad(mode === "ordinary rather than native poll" ? O.JUMP : O.JUMPBACK,0,-7), // 13 ->7
      abc(O.RETURN,1,2,0),
    ]}));
    const before=module.prototypes[module.mainProtoId]!;
    const after=shareEquivalentNumericRepeatGates(before);
    if(mode!=="equivalent") expect(after).toBe(before);
    else {
      expect(after.instructions[0]?.opcode).toBe(O.JUMP);
      expect(after.instructions[0]?.jumpTarget).toBe(7);
      expect(after.code.slice(1)).toEqual(before.code.slice(1));
    }
  });
