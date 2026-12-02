import { expect, it } from "vitest";
import { sharePollingLoopEntry } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto, ret } from "./helpers.ts";

it.each(["exact", "different source", "polling copy"] as const)(
  "rejoins only the identical non-interrupting entry to a polling loop (%s)", variant => {
    const { module } = decode(proto({
      numParams: 2, instructions: [
        ad(Opcode.LOADN, 3, 0), abc(Opcode.MOVE, 2, 1), ad(Opcode.JUMPIFNOT, 2, 5),
        ad(Opcode.JUMPIF, 0, 2), ad(Opcode.LOADN, 0, 0), ad(Opcode.JUMPBACK, 0, -5),
        abc(Opcode.MOVE, 2, variant === "different source" ? 0 : 1),
        ad(variant === "polling copy" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -6), ret(),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!, result = sharePollingLoopEntry(p);
    expect(result.instructions.find(i => i.pc === 6)?.jumpTarget).toBe(variant === "exact" ? 1 : undefined);
    expect(result.instructions.find(i => i.pc === 5)?.opcode).toBe(Opcode.JUMPBACK);
    expect(result.instructions.find(i => i.pc === 5)?.jumpTarget).toBe(1);
  },
);
