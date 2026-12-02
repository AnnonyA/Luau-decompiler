import { expect, it } from "vitest";
import { shareStepLessPrepExit } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto, ret } from "./helpers.ts";

it.each(["same cells", "different cells"] as const)(
  "shares the numeric exit only when the same cells close at that point (%s)", variant => {
    const packet = (slot: number) => [
      abc(Opcode.MOVE, 5, 0), abc(Opcode.CALL, 4, 2, 1),
      abc(Opcode.CLOSEUPVALS, slot), abc(Opcode.LOADNIL, 6),
    ];
    const { module } = decode(proto({
      numParams: 5, constants: [{kind: "number", value: 1}],
      instructions: [
        ad(Opcode.LOADN, 1, 1), ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 3, 3),
        ad(Opcode.FORNPREP, 1, 8), abc(Opcode.ADDK, 0, 0, 0), ad(Opcode.FORNLOOP, 1, -2),
        ...packet(0), ad(Opcode.JUMP, 0, 5), ret(), ...packet(variant === "different cells" ? 1 : 0), ret(),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!, result = shareStepLessPrepExit(p);
    expect(result.instructions.find(i => i.pc === 6)?.jumpTarget).toBe(variant === "same cells" ? 12 : undefined);
    expect(result === p).toBe(variant !== "same cells");
  },
);
