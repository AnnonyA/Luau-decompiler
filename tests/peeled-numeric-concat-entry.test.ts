import { expect, it } from "vitest";
import { linkNumericStepEntries } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto, ret, strings } from "./helpers.ts";

it.each(["same packet", "different operand", "interrupting adapter"] as const)(
  "rejoins an accumulator write only when the original format-call packet and step match (%s)", variant => {
    const packet = (right: boolean) => [
      abc(Opcode.MOVE, 4, 0), ad(Opcode.LOADK, 5, 0),
      ad(Opcode.LOADN, 7, right && variant === "different operand" ? 2 : 1), ad(Opcode.LOADN, 8, 1),
      abc(Opcode.NAMECALL, 5, 5), 1, abc(Opcode.CALL, 5, 4, 2),
      abc(Opcode.CONCAT, 0, 4, 5), ad(Opcode.LOADK, 4, 2),
    ];
    const { module } = decode(proto({
      maxStackSize: 9, numParams: 1, constants: strings("%s%s", "format", "trailer"),
      instructions: [
        ad(Opcode.LOADN, 1, 2), ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 3, 1),
        ad(Opcode.FORNPREP, 1, 21), ...packet(false), ad(Opcode.FORNLOOP, 1, 1), ad(Opcode.JUMP, 0, 10),
        ...packet(true), ad(variant === "interrupting adapter" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -12), ret(),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!, result = linkNumericStepEntries(p, module.prototypes);
    expect(result.instructions.find(i => i.pc === 13)?.jumpTarget).toBe(variant === "same packet" ? 4 : 15);
    expect(result === p).toBe(variant !== "same packet");
  },
);
