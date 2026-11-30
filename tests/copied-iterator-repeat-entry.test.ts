import { expect, it } from "vitest";
import { encodeE } from "../src/decode/Opcode.ts";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";

it.each(["same", "different argument", "different arity", "interruptible adapter"] as const)(
  "recognizes a peeled iterator repeat only with an equivalent prefix (%s)", variant => {
    const original = decode(proto({
      numParams: 3, maxStackSize: 12,
      instructions: [
        ad(Opcode.LOADN, 5, 1), ad(Opcode.LOADN, 4, 1),
        abc(Opcode.MUL, 5, 5, 4),                              // 2, peeled body
        abc(Opcode.MOVE, 6, 0), abc(Opcode.MOVE, 7, 1), abc(Opcode.MOVE, 8, 2),
        abc(Opcode.CALL, 6, 3, 3),
        abc(Opcode.MOVE, 2, 6), abc(Opcode.MOVE, 4, 7),         // 7, shared result moves
        abc(Opcode.LOADNIL, 9),
        ad(Opcode.JUMPIFEQ, 2, 8), 9,                          // 10 -> exit
        ad(Opcode.JUMPBACK, 0, 0),                              // 12 -> 13
        abc(Opcode.MUL, 5, 5, 4),
        abc(Opcode.MOVE, 6, 0), abc(Opcode.MOVE, 7, 1),
        abc(Opcode.MOVE, 8, variant === "different argument" ? 1 : 2),
        abc(Opcode.CALL, 6, 3, variant === "different arity" ? 4 : 3),
        variant === "interruptible adapter" ? encodeE(Opcode.JUMPX, -12) : ad(Opcode.JUMP, 0, -12),
        abc(Opcode.RETURN, 5, 2, 0),
      ],
    })).module;
    const candidate = normalizeControlFlow(original).prototypes[0]!;
    expect(candidate.instructions.filter(i => i.opcode === Opcode.CALL)).toHaveLength(variant === "same" ? 1 : 2);
    expect(candidate.instructions.some(i => i.opcode === Opcode.JUMPBACK)).toBe(true);
  },
);
