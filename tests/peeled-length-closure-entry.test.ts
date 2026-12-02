import { expect, it } from "vitest";
import { linkNumericStepEntries } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, CaptureType, decode, Opcode, proto, ret } from "./helpers.ts";

it.each(["same", "different table", "different index", "different capture"] as const)(
  "does not change how a peeled closure list computes the per-entry index (%s)", variant => {
    const packet = (copy: boolean) => [
      abc(Opcode.LENGTH, 5, copy && variant === "different table" ? 3 : 0),
      abc(Opcode.ADDK, 4, 5, copy && variant === "different index" ? 1 : 0),
      ad(Opcode.NEWCLOSURE, 5, 0),
      abc(Opcode.CAPTURE, CaptureType.VAL, copy && variant === "different capture" ? 2 : 3),
    ];
    const { module } = decode(proto({
      numParams: 1,
      children: [proto({numUpvalues: 1, instructions: [abc(Opcode.GETUPVAL, 0, 0), abc(Opcode.RETURN, 0, 2)]})],
      constants: [{kind: "number", value: 1}, {kind: "number", value: 2}],
      instructions: [
        ad(Opcode.LOADN, 1, 3), ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 3, 1),
        ad(Opcode.FORNPREP, 1, 13), ...packet(false), abc(Opcode.SETTABLE, 5, 0, 4),
        ad(Opcode.FORNLOOP, 1, 1), ad(Opcode.JUMP, 0, 6), ...packet(true),
        ad(Opcode.JUMP, 0, -8), ret(), abc(Opcode.RETURN, 0, 2),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!;
    const linked = linkNumericStepEntries(p, module.prototypes);
    expect(linked.instructions.find(i => i.pc === 9)?.jumpTarget).toBe(variant === "same" ? 4 : 11);
    expect(linked === p).toBe(variant !== "same");
  },
);
