import { expect, it } from "vitest";
import { shareMirroredFixedCallGuard } from "../src/decode/MirroredFixedCallGuard.ts";
import { abc, ad, decode, importConst, Opcode as O, proto } from "./helpers.ts";

it.each(["equivalent", "different argument", "open result", "different exit"] as const)(
  "only shares equal fixed import calls with identical decisions: %s", variant => {
    const { module } = decode(proto({numParams: 3, constants: [{kind:"string",value:"next"},importConst(["next"])], instructions: [
      ad(O.JUMPIF, 0, 7),                             // 0 -> 8
      ad(O.GETIMPORT, 3, 1), 0x40000000,              // 1
      abc(O.MOVE, 4, 1, 0),                           // 3
      abc(O.CALL, 3, 2, 2),                           // 4
      ad(O.JUMPIFNOT, 3, 9),                          // 5 -> 15
      ad(O.JUMP, 0, 7),                               // 6 -> 14
      abc(O.NOP, 0, 0, 0),                            // 7
      ad(O.GETIMPORT, 3, 1), 0x40000000,              // 8
      abc(O.MOVE, 4, variant === "different argument" ? 2 : 1, 0), // 10
      abc(O.CALL, 3, 2, variant === "open result" ? 0 : 2), // 11
      ad(O.JUMPIFNOT, 3, variant === "different exit" ? 1 : 2), // 12 -> 15
      ad(O.JUMP, 0, 0),                               // 13 -> 14
      abc(O.RETURN, 3, 2, 0),
      abc(O.RETURN, 0, 1, 0),
    ]}));
    const p = module.prototypes[module.mainProtoId]!;
    const q = shareMirroredFixedCallGuard(p);
    if (variant === "equivalent") {
      expect(q.instructions[0]?.opcode).toBe(O.JUMP);
      expect(q.instructions[0]?.jumpTarget).toBe(8);
    } else expect(q).toBe(p);
  });
