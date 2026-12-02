import { expect, it } from "vitest";
import { splitLinearOpenConsumer } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, CaptureType, decode, Opcode, proto, ret } from "./helpers.ts";

it.each(["same", "interrupt", "fixed pack"] as const)(
  "keeps a private consumer for explicit producer lanes only when safe (%s)", variant => {
    const { module } = decode(proto({
      numParams: 5,
      instructions: [
        ad(Opcode.JUMPIF, 0, 4),
        abc(Opcode.MOVE, 2, 3), abc(Opcode.CALL, 2, 1, 0), ad(Opcode.JUMP, 0, 4), ret(),
        abc(Opcode.MOVE, 2, 4), abc(Opcode.CALL, 2, 1, variant === "fixed pack" ? 2 : 0),
        ad(variant === "interrupt" ? Opcode.JUMPBACK : Opcode.JUMP, 0, 0),
        abc(Opcode.CALL, 1, 0, 1), ad(Opcode.LOADN, 5, 1), abc(Opcode.RETURN, 5, 2),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!;
    const patched = splitLinearOpenConsumer(p);
    const shared = variant === "same";
    expect(patched === p).toBe(!shared);
    expect(patched.instructions.find(i => i.pc === 3)?.jumpTarget).toBe(shared ? 11 : 8);
    expect(patched.instructions.find(i => i.pc === 7)?.jumpTarget).toBe(8);
    if (shared) {
      expect(patched.instructions.find(i => i.pc === 11)?.rawWord).toBe(abc(Opcode.CALL, 1, 0, 1));
      expect(patched.instructions.find(i => i.pc === 12)?.jumpTarget).toBe(9);
    }
  },
);

it.each(["closed cell", "open cell"] as const)(
  "keeps a dynamic argument pack without reordering a captured callee read (%s)", variant => {
    const { module } = decode(proto({
      numParams: 5,
      children: [proto({numUpvalues: 1, instructions: [ret()]})],
      instructions: [
        ad(Opcode.NEWCLOSURE, 5, 0), abc(Opcode.CAPTURE, CaptureType.REF, 1),
        variant === "closed cell" ? abc(Opcode.CLOSEUPVALS, 1) : abc(Opcode.NOP, 0),
        ad(Opcode.JUMPIF, 0, 4),
        abc(Opcode.MOVE, 2, 3), abc(Opcode.CALL, 2, 1, 0), ad(Opcode.JUMP, 0, 4), ret(),
        abc(Opcode.MOVE, 2, 4), abc(Opcode.CALL, 2, 1, 0), ad(Opcode.JUMP, 0, 0),
        abc(Opcode.CALL, 1, 0, 1), ad(Opcode.LOADN, 5, 1), abc(Opcode.RETURN, 5, 2),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!, output = splitLinearOpenConsumer(p);
    expect(output.instructions.find(i => i.pc === 6)?.jumpTarget).toBe(variant === "closed cell" ? 14 : 11);
    expect(output === p).toBe(variant !== "closed cell");
  },
);
