import { expect, it } from "vitest";
import { linkNumericStepEntries } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto, ret } from "./helpers.ts";

it.each(["same", "fixed producer", "different consumer", "interrupt"] as const)(
  "combines exact adjacent producer and consumer effects, not isolated calls (%s)", variant => {
    const packet = (right: boolean) => [
      abc(Opcode.MOVE, 5, 0), abc(Opcode.CALL, 5, 1, 1),
      abc(Opcode.MOVE, 4, 0), abc(Opcode.MOVE, 5, 0),
      abc(Opcode.CALL, 5, 1, right && variant === "fixed producer" ? 2 : 0),
      abc(Opcode.CALL, 4, 0, right && variant === "different consumer" ? 2 : 1),
    ];
    const { module } = decode(proto({
      numParams: 1,
      instructions: [
        ad(Opcode.LOADN, 1, 2), ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 3, 1),
        ad(Opcode.FORNPREP, 1, 15), ...packet(false),
        ad(Opcode.FORNLOOP, 1, 1), ad(Opcode.JUMP, 0, 7), ...packet(true),
        ad(variant === "interrupt" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -9), ret(),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!;
    const result = linkNumericStepEntries(p, module.prototypes);
    expect(result.instructions.find(i => i.pc === 10)?.jumpTarget).toBe(variant === "same" ? 4 : 12);
    expect(result === p).toBe(variant !== "same");
  },
);
