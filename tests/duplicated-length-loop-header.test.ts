import { expect, it } from "vitest";
import { shareLengthLoopHeader, shareLoopLengthSetup } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto, ret } from "./helpers.ts";

it.each(["same", "different operand", "different comparison", "different exit", "different body"] as const)(
  "joins duplicated while tests only when both ordered edges agree (%s)", variant => {
    const { module } = decode(proto({
      numParams: 5,
      constants: [{kind: "number", value: 1}],
      instructions: [
        ad(Opcode.LOADN, 1, 1), abc(Opcode.LENGTH, 2, 0, 0),
        ad(Opcode.JUMPIFNOTLE, 1, 10), 2,
        abc(Opcode.ADDK, 1, 1, 0), ad(Opcode.JUMPIF, 3, 5),
        abc(Opcode.LENGTH, 2, variant === "different operand" ? 4 : 0, 0),
        ad(variant === "different comparison" ? Opcode.JUMPIFLE : Opcode.JUMPIFNOTLE,
          1, variant === "different exit" ? 4 : 5), 2,
        ad(Opcode.JUMP, 0, variant === "different body" ? 1 : -6), ret(),
        ad(Opcode.JUMPBACK, 0, -11), ret(), abc(Opcode.RETURN, 1, 2, 0),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!;
    const output = shareLengthLoopHeader(p);
    const shared = variant === "same";
    const copy = output.instructions.find(i => i.pc === 6);
    expect(copy?.opcode).toBe(shared ? Opcode.JUMP : Opcode.LENGTH);
    expect(copy?.jumpTarget).toBe(shared ? 1 : undefined);
    expect(output.instructions.find(i => i.pc === 11)?.opcode).toBe(Opcode.JUMPBACK);
    expect(output === p).toBe(!shared);
  },
);

it.each(["same", "different reaching operand", "missing length", "different exit"] as const)(
  "preserves every length evaluation when only the comparison is shared (%s)", variant => {
    const { module } = decode(proto({
      numParams: 5,
      constants: [{kind: "number", value: 1}],
      instructions: [
        ad(Opcode.LOADN, 1, 1), abc(Opcode.LENGTH, 2, 0), ad(Opcode.JUMP, 0, 1), ret(),
        ad(Opcode.JUMPIFNOTLE, 1, 11), 2,
        abc(Opcode.ADDK, 1, 1, 0), ad(Opcode.JUMPIF, 3, 5),
        abc(Opcode.LENGTH, 2, 0), ad(Opcode.JUMPIFNOTLE, 1, variant === "different exit" ? 5 : 6), 2,
        ad(Opcode.JUMP, 0, -6), ret(),
        variant === "missing length" ? abc(Opcode.NOP, 0) :
          abc(Opcode.LENGTH, 2, variant === "different reaching operand" ? 4 : 0),
        ad(Opcode.JUMPBACK, 0, -11), ret(), abc(Opcode.RETURN, 1, 2),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!;
    const output = shareLengthLoopHeader(p), shared = variant === "same";
    expect(output.instructions.find(i => i.pc === 8)?.opcode).toBe(Opcode.LENGTH);
    expect(output.instructions.find(i => i.pc === 9)?.opcode).toBe(shared ? Opcode.JUMP : Opcode.JUMPIFNOTLE);
    expect(output.instructions.find(i => i.pc === 9)?.jumpTarget).toBe(shared ? 4 : variant === "different exit" ? 15 : 16);
    expect(output.instructions.find(i => i.pc === 14)?.opcode).toBe(Opcode.JUMPBACK);
    expect(output === p).toBe(!shared);
  },
);

it("does not relocate a repeated comparison across nested iterator phis", () => {
  const { module } = decode(proto({
    numParams: 4, constants: [{kind: "number", value: 1}],
    instructions: [
      ad(Opcode.LOADN, 1, 1), abc(Opcode.LENGTH, 2, 0), ad(Opcode.JUMPIFNOTLE, 1, 17), 2,
      abc(Opcode.ADDK, 1, 1, 0), ad(Opcode.JUMPIF, 3, 12),
      ad(Opcode.LOADN, 4, 1), ad(Opcode.LOADN, 5, 1), ad(Opcode.LOADN, 6, 1),
      ad(Opcode.FORNPREP, 4, 2), abc(Opcode.NOP, 0), ad(Opcode.FORNLOOP, 4, -2),
      abc(Opcode.LENGTH, 2, 0), ad(Opcode.JUMPIFNOTLE, 1, 6), 2, ad(Opcode.JUMP, 0, -12),
      ret(), ret(), ad(Opcode.JUMPBACK, 0, -18), ret(), abc(Opcode.RETURN, 1, 2),
    ],
  }));
  const p = module.prototypes[module.mainProtoId]!;
  expect(shareLengthLoopHeader(p)).toBe(p);
});

it.each(["same", "different length", "different setup", "no poll"] as const)(
  "shares equivalent length setup before the same loop comparison (%s)", variant => {
    const { module } = decode(proto({
      numParams: 6, constants: [{kind: "number", value: 1}],
      instructions: [
        ad(Opcode.LOADN, 1, 1), abc(Opcode.LENGTH, 2, 0), ad(Opcode.LOADN, 4, 30),
        abc(Opcode.MUL, 4, 4, 4), ad(Opcode.JUMP, 0, 3), ret(), ret(), ret(),
        ad(Opcode.JUMPIFNOTLE, 1, 12), 2,
        abc(Opcode.ADDK, 1, 1, 0), ad(Opcode.JUMPIF, 3, 6),
        abc(Opcode.LENGTH, 2, variant === "different length" ? 5 : 0),
        ad(Opcode.LOADN, 4, variant === "different setup" ? 31 : 30),
        abc(Opcode.MUL, 4, 4, 4), ad(Opcode.JUMP, 0, -8), ret(), ret(),
        ad(variant === "no poll" ? Opcode.JUMP : Opcode.JUMPBACK, 0, -18), ret(), ret(),
        abc(Opcode.RETURN, 1, 2),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!;
    const linked = shareLoopLengthSetup(p), shared = variant === "same";
    expect(linked.instructions.find(i => i.pc === 12)?.jumpTarget).toBe(shared ? 1 : undefined);
    expect(linked.instructions.find(i => i.pc === 1)?.opcode).toBe(Opcode.LENGTH);
    expect(linked === p).toBe(!shared);
  },
);
