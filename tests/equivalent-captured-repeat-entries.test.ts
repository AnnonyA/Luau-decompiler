import { expect, it } from "vitest";
import { shareEquivalentCapturedRepeatEntry, shareEquivalentScalarLoopEntries } from "../src/decode/EquivalentCapturedRepeatEntries.ts";
import { abc, ad, CaptureType, decode, Opcode as O, proto, strings } from "./helpers.ts";

it.each(["equivalent", "different method", "different capture", "open call", "scratch observed"] as const)(
  "preserves the poll, joining only equivalent captured repeat entries: %s", variant => {
    const child = proto({ maxStackSize: 2, numUpvalues: 1,
      instructions: [abc(O.GETUPVAL, 0, 0, 0), abc(O.RETURN, 0, 2, 0)] });
    const { module } = decode(proto({ numParams: 3, maxStackSize: 9, children: [child], constants: strings("one", "two"), instructions: [
      ad(O.JUMPIFNOT, 0, 9),                       // 0 -> 10
      ad(O.LOADN, 7, 42),                           // 1
      abc(O.MOVE, 3, 1, 0),                        // 2
      abc(O.MOVE, 5, 2, 0),                        // 3
      abc(O.NAMECALL, 3, 3, 0), 0,                 // 4
      abc(O.CALL, 3, 3, 2),                        // 6
      ad(O.NEWCLOSURE, 6, 0),                       // 7
      abc(O.CAPTURE, CaptureType.REF, 7, 0),       // 8
      ad(O.JUMP, 0, 11),                            // 9 -> 21
      ad(O.LOADN, 7, 42),                           // 10
      ad(O.JUMPIFNOT, 2, 1),                        // 11 -> 13
      ad(O.LOADN, 8, 99),                           // 12
      abc(O.MOVE, 3, 1, 0),                        // 13
      abc(O.MOVE, 5, 2, 0),                        // 14
      abc(O.NAMECALL, 3, 3, 0), variant === "different method" ? 1 : 0, // 15
      abc(O.CALL, 3, 3, variant === "open call" ? 0 : 2), // 17
      ad(O.NEWCLOSURE, 6, 0),                       // 18
      abc(O.CAPTURE, CaptureType.REF, variant === "different capture" ? 2 : 7, 0), // 19
      ad(O.JUMP, 0, 0),                             // 20 -> 21
      ad(O.JUMPIF, 1, 2),                           // 21 -> 24
      abc(O.CLOSEUPVALS, 7, 0, 0),                 // 22
      ad(O.JUMPBACK, 0, -14),                       // 23 -> 10
      abc(O.CLOSEUPVALS, 7, 0, 0),                 // 24
      abc(O.RETURN, variant === "scratch observed" ? 8 : 6, 2, 0), // 25
    ] }));
    const before = module.prototypes[module.mainProtoId]!;
    const after = shareEquivalentCapturedRepeatEntry(before);
    if (variant !== "equivalent") {
      expect(after).toBe(before);
    } else {
      expect(after.instructions[0]?.opcode).toBe(O.JUMP);
      expect(after.instructions[0]?.jumpTarget).toBe(10);
      expect(after.code.slice(1)).toEqual(before.code.slice(1));
    }
  });

it.each(["equivalent", "different bound value", "observed scratch"] as const)(
  "joins matching first numeric adapters without changing the native step: %s", variant => {
    const { module } = decode(proto({ numParams: 1, maxStackSize: 6, instructions: [
      ad(O.LOADN, 1, 2),                             // 0 limit
      ad(O.LOADN, 2, 1),                             // 1 step
      ad(O.LOADN, 3, 1),                             // 2 index
      ad(O.FORNPREP, 1, 8),                          // 3 -> 12
      ad(O.JUMPIF, 0, 3),                            // 4 -> 8
      ad(O.LOADN, 4, 42),                            // 5
      ad(O.JUMP, 0, 4),                              // 6 -> 11
      abc(O.NOP, 0, 0, 0),                           // 7
      ad(O.LOADN, 4, variant === "different bound value" ? 43 : 42), // 8
      ad(O.LOADN, 5, 8),                             // 9
      ad(O.JUMP, 0, 0),                              // 10 -> 11
      ad(O.FORNLOOP, 1, -4),                         // 11 -> 8
      abc(O.RETURN, variant === "observed scratch" ? 5 : 4, 2, 0), // 12
    ] }));
    const before = module.prototypes[module.mainProtoId]!;
    const after = shareEquivalentScalarLoopEntries(before);
    if (variant !== "equivalent") expect(after).toBe(before);
    else {
      expect(after.instructions[4]?.opcode).toBe(O.JUMP);
      expect(after.instructions[4]?.jumpTarget).toBe(8);
      expect(after.code.slice(5)).toEqual(before.code.slice(5));
    }
  });
