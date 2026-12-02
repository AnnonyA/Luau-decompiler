import { expect, it } from "vitest";
import { shareCallSetupPrefix } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto, ret, strings } from "./helpers.ts";

it.each(["same lookup", "different lookup", "polling route"] as const)(
  "shares the exact exit lookup before a common first argument (%s)", variant => {
    const { module } = decode(proto({
      numParams: 1, constants: strings("out", "other", "marker"),
      instructions: [
        ad(Opcode.JUMPIF, 0, 4), abc(Opcode.GETGLOBAL, 1), 0,
        ad(variant === "polling route" ? Opcode.JUMPBACK : Opcode.JUMP, 0, 3), ret(),
        abc(Opcode.GETGLOBAL, 1), variant === "different lookup" ? 1 : 0,
        ad(Opcode.LOADK, 2, 2), abc(Opcode.CALL, 1, 2, 1), ret(),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!, linked = shareCallSetupPrefix(p);
    expect(linked.instructions.find(i => i.pc === 1)?.jumpTarget).toBe(variant === "same lookup" ? 5 : undefined);
    expect(linked === p).toBe(variant !== "same lookup");
  },
);
