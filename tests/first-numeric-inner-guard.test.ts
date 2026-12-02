import { expect, it } from "vitest";
import { restoreLiteralFirstWhileTest } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto, ret } from "./helpers.ts";

it.each(["proved route", "other route", "unknown value", "known boolean", "unknown without poll"] as const)(
  "reinstates the inner test only on its proved initial numeric iteration (%s)", variant => {
    const withoutPoll = variant === "known boolean" || variant === "unknown without poll";
    const initial = variant === "known boolean" ? abc(Opcode.LOADB, 0, 1) :
      variant === "unknown value" || variant === "unknown without poll" ? abc(Opcode.NOP, 0) :
      ad(Opcode.LOADN, 0, variant === "other route" ? 1 : 27);
    const { module } = decode(proto({
      numParams: 1, constants: [{kind: "number", value: 1}],
      instructions: [
        initial,
        ad(Opcode.LOADN, 1, 2), ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 3, 1), ad(Opcode.FORNPREP, 1, 8),
        ad(Opcode.LOADN, 0, 1), ad(withoutPoll ? Opcode.JUMP : Opcode.JUMPBACK, 0, 1), ret(),
        ad(Opcode.JUMPXEQKN, 0, 2), 0, ad(Opcode.JUMP, 0, -6),
        ad(Opcode.FORNLOOP, 1, -4), ad(Opcode.JUMP, 0, 0), abc(Opcode.RETURN, 0, 2),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!, output = restoreLiteralFirstWhileTest(p);
    const inserted = variant === "proved route" || variant === "known boolean";
    expect(output === p).toBe(!inserted);
    expect(output.instructions.find(i => i.pc === 5)?.jumpTarget).toBe(inserted ? 9 : undefined);
    const originalRoute = output.instructions.find(i => i.pc === (inserted ? 7 : 6));
    expect(originalRoute?.jumpTarget).toBe(inserted ? 9 : 8);
    expect(originalRoute?.opcode).toBe(withoutPoll ? Opcode.JUMP : Opcode.JUMPBACK);
    expect(output.instructions.find(i => i.originalPc === 10)?.jumpTarget).toBe(inserted ? 6 : undefined);
  },
);

it.each(["known nil", "known true", "unknown flag"] as const)(
  "keeps a later truth-dependent side entry when only the initial route is proved (%s)", variant => {
    const start = variant === "known nil" ? abc(Opcode.LOADNIL, 0) :
      variant === "known true" ? abc(Opcode.LOADB, 0, 1) : abc(Opcode.NOP, 0);
    const {module} = decode(proto({
      numParams: 1, instructions: [
        start, ad(Opcode.LOADN, 1, 2), ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 3, 1),
        ad(Opcode.FORNPREP, 1, 7), abc(Opcode.LOADB, 0, 1), ad(Opcode.JUMP, 0, 1), ret(),
        ad(Opcode.JUMPIF, 0, 1), ad(Opcode.JUMP, 0, -5), ad(Opcode.FORNLOOP, 1, -3),
        ad(Opcode.JUMP, 0, 0), abc(Opcode.RETURN, 0, 2),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!, result = restoreLiteralFirstWhileTest(p);
    const inserted = variant === "known nil";
    expect(result === p).toBe(!inserted);
    expect(result.instructions.find(i => i.pc === 5)?.jumpTarget).toBe(inserted ? 9 : undefined);
    expect(result.instructions.find(i => i.opcode === Opcode.JUMPIF)?.jumpTarget).toBe(inserted ? 11 : 10);
  },
);
