import { expect, it } from "vitest";
import { shareOpenListLanes } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";

it.each(["same suffix", "different string argument", "different subscript", "poll"] as const)(
  "keeps the preceding table field on its original branch before a common open append (%s)", variant => {
    const constants = [
      {kind: "string" as const, value: "select"}, {kind: "string" as const, value: "#"},
      {kind: "number" as const, value: 1}, {kind: "number" as const, value: 2},
    ];
    const packet = (right: boolean) => [
      abc(Opcode.GETGLOBAL, 4), 0,
      ad(Opcode.LOADK, 5, right && variant === "different string argument" ? 2 : 1),
      abc(Opcode.GETVARARGS, 6), abc(Opcode.CALL, 4),
      abc(Opcode.SETLIST, 1, 2), 1,
      ad(Opcode.LOADK, 2, right && variant === "different subscript" ? 3 : 2), abc(Opcode.GETTABLE, 3, 1, 2),
    ];
    const { module } = decode(proto({
      numParams: 1, isVararg: true, constants,
      instructions: [
        abc(Opcode.PREPVARARGS, 1), abc(Opcode.NEWTABLE, 1), 3,
        ad(Opcode.JUMPIF, 0, 11), ad(Opcode.LOADN, 3, 7), ...packet(false),
        ad(variant === "poll" ? Opcode.JUMPBACK : Opcode.JUMP, 0, 10),
        ad(Opcode.LOADN, 3, 9), ...packet(true), abc(Opcode.RETURN, 1, 2),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!, output = shareOpenListLanes(p);
    expect(output.instructions.find(i => i.pc === 4)?.d).toBe(7);
    expect(output.instructions.find(i => i.pc === 15)?.d).toBe(9);
    expect(output.instructions.find(i => i.pc === 5)?.jumpTarget).toBe(variant === "same suffix" ? 16 : undefined);
    expect(output === p).toBe(variant !== "same suffix");
  },
);
