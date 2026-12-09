import { expect, it } from "vitest";
import { shareKnownNumericPretest } from "../src/decode/KnownNumericPretest.ts";
import { abc, ad, decode, Opcode as O, proto } from "./helpers.ts";

it.each(["known true", "same first edge", "known false", "unproved input", "not a native poll"] as const)(
  "reuses the real numeric header only for a proved first test: %s", mode => {
    const { module } = decode(proto({ maxStackSize: 6, numParams: 2, instructions: [
      ad(O.LOADN, 2, 3),                             // bound
      mode === "unproved input" ? abc(O.MOVE, 3, 1, 0) : ad(O.LOADN, 3, mode === "known false" ? 5 : 0),
      ad(O.JUMPIF, 0, mode === "same first edge" ? 0 : 2), // alternatively bypass comparison
      ad(O.JUMPIFNOTLT, 3, 5), 2,                   // exit 9
      abc(O.MOVE, 4, 3, 0),
      ad(O.LOADN, 5, 1),
      abc(O.ADD, 3, 3, 5),
      ad(mode === "not a native poll" ? O.JUMP : O.JUMPBACK, 0, -6),
      abc(O.RETURN, 3, 2, 0),
    ]}));
    const before = module.prototypes[module.mainProtoId]!;
    const after = shareKnownNumericPretest(before);
    if (mode === "known true" || mode === "same first edge") {
      expect(after.instructions[2]?.opcode).toBe(O.JUMP);
      expect(after.instructions[2]?.jumpTarget).toBe(3);
      expect(after.code.slice(3)).toEqual(before.code.slice(3));
    } else expect(after).toBe(before);
  });
