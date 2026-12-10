import { expect, it } from "vitest";
import { shareGuardedLiteralEntry } from "../src/decode/GuardedLiteralEntry.ts";
import { splitPrivatePolledCounterLatch } from "../src/decode/PrivatePolledCounterLatch.ts";
import { shareEquivalentGuardedConstructorEntry } from "../src/decode/EquivalentCapturedRepeatEntries.ts";
import { abc, ad, CaptureType, decode, Opcode as O, proto, strings } from "./helpers.ts";

it.each(["equivalent", "different literal", "different predicate", "foreign edge"] as const)(
  "only shares the direct literal when the scratch producer dominates its own arm: %s", variant => {
    const { module } = decode(proto({numParams: 2, constants: strings("a", "b"), instructions: [
      ad(O.JUMPIFNOT, 0, 1),                          // 0 -> 2
      ad(O.LOADK, 4, 0),                              // 1
      ad(O.JUMPIFNOT, variant === "different predicate" ? 1 : 0, 4), // 2 -> 7
      abc(O.MOVE, 2, 4, 0),                           // 3
      ad(O.JUMPIF, 1, 5),                             // 4 -> 10
      ad(O.JUMP, 0, 5),                               // 5 -> 11
      variant === "foreign edge" ? ad(O.JUMP, 0, -5) : abc(O.NOP, 0, 0, 0), // 6
      ad(O.LOADK, 2, variant === "different literal" ? 1 : 0), // 7
      ad(O.JUMPIF, 1, 1),                             // 8 -> 10
      ad(O.JUMP, 0, 1),                               // 9 -> 11
      abc(O.RETURN, 2, 2, 0),
      abc(O.RETURN, 0, 2, 0),
    ]}));
    const p = module.prototypes[module.mainProtoId]!;
    const q = shareGuardedLiteralEntry(p);
    if (variant === "equivalent") {
      expect(q.instructions[2]?.opcode).toBe(O.JUMP);
      expect(q.instructions[2]?.jumpTarget).toBe(7);
    } else expect(q).toBe(p);
  });

it.each(["shared", "open consumer", "wrong lookup", "plain jump"] as const)(
  "clones only the polled adapter and preserves its native poll: %s", variant => {
    const { module } = decode(proto({numParams: 2, constants: [{kind:"number",value:1}], instructions: [
      ad(O.LOADN, 2, 0),
      abc(O.ADDK, 2, 2, 0),                           // 1 shared increment
      ad(O.JUMP, 0, 0),                               // 2 -> 3
      abc(O.GETTABLE, 3, 1, variant === "wrong lookup" ? 0 : 2), // 3
      ad(O.JUMPIFNOT, 3, 2),                          // 4 -> 7
      variant === "open consumer" ? abc(O.CALL, 4, 0, 1) : abc(O.MOVE, 4, 3, 0), // 5
      ad(variant === "plain jump" ? O.JUMP : O.JUMPBACK, 0, -6), // 6 -> 1
      abc(O.RETURN, 2, 2, 0),
    ]}));
    const p = module.prototypes[module.mainProtoId]!;
    const q = splitPrivatePolledCounterLatch(p);
    if (variant === "shared") {
      expect(q.instructions[6]?.opcode).toBe(O.JUMPBACK);
      expect(q.instructions[6]?.jumpTarget).toBe(8);
      expect(q.instructions[8]?.rawWord).toBe(p.instructions[1]?.rawWord);
      expect(q.instructions[9]?.jumpTarget).toBe(3);
      expect(q.code.slice(0,6)).toEqual(p.code.slice(0,6));
    } else expect(q).toBe(p);
  });

it.each(["same writes", "different key", "different capture", "recursive destination"] as const)(
  "requires ordered matching constructor writes and captures: %s", variant => {
    const child = proto({maxStackSize: 2, numUpvalues: 1,
      instructions:[abc(O.GETUPVAL,0,0,0),abc(O.RETURN,0,2,0)]});
    const { module } = decode(proto({numParams: 2, children:[child], constants:strings("a"),instructions:[
      ad(O.LOADK, 2, 0),                              // 0
      ad(O.JUMPIF, 0, 8),                             // 1 -> 10
      ad(O.LOADK, 3, 0),                              // 2
      abc(O.SETLIST, 1, 3, 2), 1,                     // 3
      ad(O.NEWCLOSURE, 4, 0),                         // 5
      abc(O.CAPTURE, CaptureType.REF, variant === "recursive destination" ? 4 : 2, 0), // 6
      ad(O.JUMP, 0, 8),                               // 7 -> 16
      abc(O.NOP, 0, 0, 0), abc(O.NOP, 0, 0, 0),       // 8,9
      ad(O.LOADK, 3, 0),                              // 10
      abc(O.SETLIST, 1, 3, 2), variant === "different key" ? 2 : 1, // 11
      ad(O.NEWCLOSURE, 4, 0),                         // 13
      abc(O.CAPTURE, CaptureType.REF, variant === "different capture" ? 1 : variant === "recursive destination" ? 4 : 2, 0), // 14
      ad(O.JUMP, 0, 0),                               // 15 -> 16
      abc(O.RETURN, 4, 2, 0),
    ]}));
    const p = module.prototypes[module.mainProtoId]!;
    const q = shareEquivalentGuardedConstructorEntry(p);
    if (variant === "same writes") expect(q.instructions[1]?.opcode).toBe(O.JUMP);
    else expect(q).toBe(p);
  });
