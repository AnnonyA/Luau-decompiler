import { expect, it } from "vitest";
import { threadKnownTruthEntries } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto, ret } from "./helpers.ts";

it.each(["resets the tested slot", "resets a different slot"] as const)(
  "threads a proved nil-reset edge without replacing its polling opcode (%s)", variant => {
    const { module } = decode(proto({
      numParams: 2,
      instructions: [
        ad(Opcode.JUMPIFNOT, 0, 3),
        abc(Opcode.LOADNIL, variant === "resets the tested slot" ? 1 : 2),
        ad(Opcode.JUMPBACK, 0, 1), ret(),
        ad(Opcode.JUMPIFNOT, 1, 1), ad(Opcode.JUMP, 0, -5), abc(Opcode.RETURN, 1, 2), ret(),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!, result = threadKnownTruthEntries(p);
    expect(result.instructions.find(i => i.pc === 2)?.opcode).toBe(Opcode.JUMPBACK);
    expect(result.instructions.find(i => i.pc === 2)?.jumpTarget).toBe(variant === "resets the tested slot" ? 6 : 4);
    expect(result.instructions.find(i => i.pc === 4)?.opcode).toBe(Opcode.JUMPIFNOT);
  },
);
