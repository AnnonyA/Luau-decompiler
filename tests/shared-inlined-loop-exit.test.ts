import { expect, it } from "vitest";
import { shareInlinedLoopExitGuard } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto, ret } from "./helpers.ts";

it.each(["same arithmetic", "different power", "polling route"] as const)(
  "unifies a repeated exit guard only when it reaches the same ordered routes (%s)", variant => {
    const packet = (normal: boolean) => [
      abc(Opcode.IDIVK, 2, 0, 0),
      abc(Opcode.POWK, 3, 2, normal && variant === "different power" ? 2 : 1),
      ad(Opcode.JUMPXEQKN, 3, normal ? 2 : 10), 1,
    ];
    const { module } = decode(proto({
      numParams: 2, constants: [{kind: "number", value: -2.5}, {kind: "number", value: 0},
        {kind: "number", value: 1}],
      instructions: [
        ad(Opcode.JUMPIFNOT, 0, 11), ad(Opcode.JUMPIF, 1, 2), ad(Opcode.JUMPBACK, 0, -3), ret(),
        ...packet(false), ad(variant === "polling route" ? Opcode.JUMPBACK : Opcode.JUMP, 0, 9),
        ret(), ret(), ret(), ...packet(true), ad(Opcode.JUMP, 0, 1),
        abc(Opcode.RETURN, 0, 2), abc(Opcode.RETURN, 1, 2),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!, output = shareInlinedLoopExitGuard(p);
    expect(output.instructions.find(i => i.pc === 4)?.jumpTarget).toBe(variant === "same arithmetic" ? 12 : undefined);
    expect(output === p).toBe(variant !== "same arithmetic");
    expect(output.instructions.find(i => i.pc === 2)?.opcode).toBe(Opcode.JUMPBACK);
  },
);
