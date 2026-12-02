import { expect, it } from "vitest";
import { linkNumericStepEntries } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto, ret } from "./helpers.ts";

it.each(["same template", "different template", "poll"] as const)(
  "shares a numeric entry without merging the dynamic table allocations (%s)", variant => {
    const { module } = decode(proto({
      numParams: 4, constants: [{kind: "table", keys: []}, {kind: "table", keys: []}],
      instructions: [
        ad(Opcode.LOADN, 0, 2), ad(Opcode.LOADN, 1, 1), ad(Opcode.LOADN, 2, 1),
        ad(Opcode.FORNPREP, 0, 7), ad(Opcode.DUPTABLE, 4, 0), abc(Opcode.CALL, 3, 2, 1),
        ad(Opcode.FORNLOOP, 0, 1), ad(Opcode.JUMP, 0, 3),
        ad(Opcode.DUPTABLE, 4, variant === "different template" ? 1 : 0),
        ad(variant === "poll" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -5), ret(), ret(),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!, result = linkNumericStepEntries(p, module.prototypes);
    expect(result.instructions.find(i => i.opcode === Opcode.FORNLOOP)?.jumpTarget).toBe(variant === "same template" ? 4 : 8);
    expect(result === p).toBe(variant !== "same template");
  },
);
