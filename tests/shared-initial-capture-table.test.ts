import { expect, it } from "vitest";
import { shareInitialCapturedTableCell } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, CaptureType, decode, Opcode, proto, ret } from "./helpers.ts";

it.each(["same packet", "different field", "polling continuation"] as const)(
  "keeps the common captured accumulator without combining different stores (%s)", variant => {
    const packet = (right: boolean) => [
      abc(Opcode.NEWTABLE, 3), 2, ad(Opcode.LOADN, 4, 0), ad(Opcode.NEWCLOSURE, 5, 0),
      abc(Opcode.CAPTURE, CaptureType.REF, 2), abc(Opcode.CAPTURE, CaptureType.REF, 4),
      abc(Opcode.SETTABLEN, 5, 3, right && variant === "different field" ? 1 : 0),
      abc(Opcode.SUBK, 2, 2, 0),
    ];
    const { module } = decode(proto({
      numParams: 1, constants: [{kind: "number", value: 0.5}],
      children: [proto({numUpvalues: 2, instructions: [ret()]})],
      instructions: [
        ad(Opcode.JUMPIF, 0, 10), ad(Opcode.LOADN, 2, 11), ...packet(false),
        ad(variant === "polling continuation" ? Opcode.JUMPBACK : Opcode.JUMP, 0, 10),
        ad(Opcode.LOADN, 2, 22), ...packet(true), ad(Opcode.JUMP, 0, 0),
        abc(Opcode.CLOSEUPVALS, 4), ret(),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!, result = shareInitialCapturedTableCell(p);
    expect(result.instructions.find(i => i.pc === 11)?.d).toBe(22);
    expect(result.instructions.find(i => i.pc === 12)?.jumpTarget).toBe(variant === "same packet" ? 2 : undefined);
    expect(result === p).toBe(variant !== "same packet");
  },
);
