import { expect, it } from "vitest";
import { linkNumericStepEntries } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto, ret } from "./helpers.ts";

it.each(["same", "different template", "different exponent", "different tail"] as const)(
  "shares only equivalent cached closure loop openings (%s)", (variant) => {
    const { module } = decode(proto({
      children: [proto({instructions: [ret()]}), proto({instructions: [ret()]})],
      constants: [
        {kind: "closure", protoId: 0}, {kind: "closure", protoId: 1},
        {kind: "number", value: 2}, {kind: "number", value: 3},
      ],
      instructions: [
        ad(Opcode.LOADN, 0, 3), ad(Opcode.LOADN, 1, 1), ad(Opcode.LOADN, 2, 1),
        ad(Opcode.FORNPREP, 0, 9),
        ad(Opcode.DUPCLOSURE, 3, 0), abc(Opcode.POWK, 4, 2, 2), ad(Opcode.JUMP, 0, 0),
        abc(Opcode.CALL, 3, 2, 1), ad(Opcode.FORNLOOP, 0, 1), ad(Opcode.JUMP, 0, 3),
        ad(Opcode.DUPCLOSURE, 3, variant === "different template" ? 1 : 0),
        abc(Opcode.POWK, 4, 2, variant === "different exponent" ? 3 : 2),
        variant === "different tail" ? ret() : ad(Opcode.JUMP, 0, -6),
        ret(),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!;
    const linked = linkNumericStepEntries(p, module.prototypes);
    expect(linked.instructions.find(i => i.pc === 8)?.jumpTarget).toBe(variant === "same" ? 4 : 10);
    expect(linked === p).toBe(variant !== "same");
  },
);
