import { expect, it } from "vitest";
import { factorRefGuardArms } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, CaptureType, decode, Opcode, proto, ret } from "./helpers.ts";

it.each(["same cell", "different cell", "interrupt before join"] as const)(
  "keeps the branch-specific initializer while sharing only the identical capture call (%s)", variant => {
    const packet = (cell: number) => [
      ad(Opcode.NEWCLOSURE, 3, 0), abc(Opcode.CAPTURE, CaptureType.REF, cell),
      abc(Opcode.MOVE, 4, 3), abc(Opcode.CALL, 4, 1, 1),
    ];
    const { module } = decode(proto({
      numParams: 2, children: [proto({numUpvalues: 1, instructions: [ret()]})],
      instructions: [
        ad(Opcode.JUMPIF, 0, 6), ad(Opcode.LOADN, 2, 11), ...packet(2),
        ad(variant === "interrupt before join" ? Opcode.JUMPBACK : Opcode.JUMP, 0, 5),
        ad(Opcode.LOADN, 2, 22), ...packet(variant === "different cell" ? 1 : 2),
        abc(Opcode.RETURN, 3, 2),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!;
    const result = factorRefGuardArms(p, module.prototypes);
    expect(result.instructions.find(i => i.pc === 7)?.d).toBe(22);
    expect(result.instructions.find(i => i.pc === 8)?.jumpTarget).toBe(variant === "same cell" ? 2 : undefined);
    expect(result === p).toBe(variant !== "same cell");
  },
);
