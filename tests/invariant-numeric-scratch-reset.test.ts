import { expect, it } from "vitest";
import { linkInvariantNumericGuard } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";

it.each(["same", "different reset", "changed guard", "interrupt"] as const)(
  "retains the exact reset when removing an invariant dispatch (%s)", variant => {
    const { module } = decode(proto({instructions: [
      abc(Opcode.LOADB, 0, 1), ad(Opcode.LOADN, 1, 3), ad(Opcode.LOADN, 2, 1),
      ad(Opcode.LOADN, 3, 1), ad(Opcode.FORNPREP, 1, 9),
      abc(Opcode.LOADNIL, 4),
      variant === "changed guard" ? abc(Opcode.LOADB, 0, 0) : abc(Opcode.MOVE, 5, 4),
      ad(Opcode.FORNLOOP, 1, 1), ad(Opcode.JUMP, 0, 5),
      variant === "different reset" ? ad(Opcode.LOADN, 4, 1) : abc(Opcode.LOADNIL, 4),
      ad(Opcode.JUMPIFNOT, 0, 1), ad(variant === "interrupt" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -6),
      ad(Opcode.LOADN, 4, 1), ad(Opcode.JUMP, 0, -7), abc(Opcode.RETURN, 5, 2),
    ]}));
    const p = module.prototypes[module.mainProtoId]!;
    const linked = linkInvariantNumericGuard(p), shared = variant === "same";
    expect(linked.instructions.find(i => i.pc === 7)?.jumpTarget).toBe(shared ? 5 : 9);
    expect(linked.instructions.find(i => i.pc === 5)?.opcode).toBe(Opcode.LOADNIL);
    expect(linked === p).toBe(!shared);
  },
);
