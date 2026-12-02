import { expect, it } from "vitest";
import { linkNumericStepEntries } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, CaptureType, decode, Opcode, proto } from "./helpers.ts";

it.each(["same", "different cell", "different operand", "poll"] as const)(
  "rejoins a copied numeric REF mutation only with the same closure, operands and ordinary tail (%s)", variant => {
    const packet = (copy: boolean) => [
      abc(Opcode.MUL, 0, 0, copy && variant === "different operand" ? 2 : 3),
      ad(Opcode.NEWCLOSURE, 4, 0),
      abc(Opcode.CAPTURE, CaptureType.REF, copy && variant === "different cell" ? 1 : 0),
      abc(Opcode.MOVE, 5, 4),
    ];
    const { module } = decode(proto({
      children: [proto({numUpvalues: 1, instructions: [abc(Opcode.RETURN, 0, 1)]})],
      instructions: [
        ad(Opcode.LOADN, 0, 1), ad(Opcode.LOADN, 1, 2), ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 3, 1),
        ad(Opcode.FORNPREP, 1, 12), ...packet(false), abc(Opcode.CALL, 5, 1, 1),
        ad(Opcode.FORNLOOP, 1, 1), ad(Opcode.JUMP, 0, 5), ...packet(true),
        ad(variant === "poll" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -8),
        abc(Opcode.CLOSEUPVALS, 0), abc(Opcode.RETURN, 0, 2),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!, output = linkNumericStepEntries(p, module.prototypes);
    expect(output.instructions.find(i => i.pc === 10)?.jumpTarget).toBe(variant === "same" ? 5 : 12);
    expect(output === p).toBe(variant !== "same");
  },
);
