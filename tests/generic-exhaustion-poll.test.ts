import { expect, it } from "vitest";
import { abc, ad, Opcode, proto, sourceOf } from "./helpers.ts";

it.each(["poll only", "exhaustion writes"] as const)(
  "does not turn a terminal generic iterator's shared outer guard into an outer break (%s)", variant => {
    const output = sourceOf(proto({
      numParams: 1, constants: [{kind: "number", value: 1}],
      instructions: [
        ad(Opcode.LOADN, 1, 0), abc(Opcode.ADDK, 1, 1, 0), abc(Opcode.MOVE, 2, 0),
        abc(Opcode.LOADNIL, 3), abc(Opcode.LOADNIL, 4), ad(Opcode.FORGPREP, 2, 5),
        ad(Opcode.LOADN, 5, 3), ad(Opcode.JUMPIFEQ, 1, 2), 5, ad(Opcode.JUMP, 0, -9),
        abc(Opcode.RETURN, 1, 2), ad(Opcode.FORGLOOP, 2, -6), 2,
        ...(variant === "exhaustion writes" ? [ad(Opcode.LOADN, 1, 11), ad(Opcode.JUMPBACK, 0, -9)]
          : [ad(Opcode.JUMPBACK, 0, -8)]),
      ],
    }));
    expect(output).toMatch(/for [^\n]+ in [^\n]+ do/);
    if (variant === "exhaustion writes") expect(output).toMatch(/\b11\b/);
    else {
      expect(output).toMatch(/\buntil\b/);
      expect(output).not.toMatch(/^ {4}break$/m);
      expect(output).toMatch(/^ {8}break$/m);
    }
  },
);
