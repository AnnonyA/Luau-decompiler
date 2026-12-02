import { expect, it } from "vitest";
import { shareRepeatParityEntry } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto, ret } from "./helpers.ts";

it.each(["same", "different operand", "different destination", "polling adapter"] as const)(
  "merges the entire parity step only when both ordered continuations match (%s)", variant => {
    const packet = (copy: boolean) => [
      abc(Opcode.ADDK, 1, 1, 0),
      abc(Opcode.MODK, 2, 1, copy && variant === "different operand" ? 0 : 1),
      ad(Opcode.LOADK, 3, 0),
      ad(Opcode.JUMPIFEQ, 2, copy ? (variant === "different destination" ? -6 : -8) : 2), 3,
    ];
    const { module } = decode(proto({
      numParams: 1, constants: [{kind: "number", value: 1}, {kind: "number", value: 2}],
      instructions: [
        ad(Opcode.LOADN, 1, 0), ...packet(false), ad(Opcode.JUMP, 0, 2),
        ad(Opcode.JUMPIF, 0, 3), ad(Opcode.JUMPBACK, 0, -8), ret(), ret(), ...packet(true),
        ad(variant === "polling adapter" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -8), ret(),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!;
    const output = shareRepeatParityEntry(p);
    expect(output.instructions.find(i => i.pc === 11)?.jumpTarget).toBe(variant === "same" ? 1 : undefined);
    expect(output.instructions.find(i => i.pc === 8)?.opcode).toBe(Opcode.JUMPBACK);
    expect(output === p).toBe(variant !== "same");
  },
);

it.each(["same product", "reversed product", "other route"] as const)(
  "keeps the outer setup before joining an exact inner product guard (%s)", variant => {
    const packet = (copy: boolean) => [
      abc(Opcode.ADDK, 1, 1, 0),
      abc(Opcode.MUL, 2, copy && variant === "reversed product" ? 1 : 4, copy && variant === "reversed product" ? 4 : 1),
      ad(Opcode.LOADK, 3, 1),
      ad(Opcode.JUMPIFLT, 3, copy ? (variant === "other route" ? -6 : -8) : 2), 2,
    ];
    const { module } = decode(proto({
      numParams: 5, constants: [{kind: "number", value: 1}, {kind: "number", value: 6}],
      instructions: [
        ad(Opcode.LOADN, 1, 0), ...packet(false), ad(Opcode.JUMP, 0, 2),
        ad(Opcode.JUMPIF, 0, 3), ad(Opcode.JUMPBACK, 0, 2), ret(), ret(), ...packet(true),
        ad(Opcode.JUMP, 0, -8), ret(),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!, output = shareRepeatParityEntry(p);
    expect(output.instructions.find(i => i.pc === 0)?.opcode).toBe(Opcode.LOADN);
    expect(output.instructions.find(i => i.pc === 1)?.jumpTarget).toBe(variant === "same product" ? 11 : undefined);
    expect(output.instructions.find(i => i.pc === 8)?.opcode).toBe(Opcode.JUMPBACK);
    expect(output === p).toBe(variant !== "same product");
  },
);

it.each(["same string", "different string", "other exit"] as const)(
  "folds an ordinary repeated string guard only when both copies are exact (%s)", variant => {
    const packet = (copy: boolean) => [
      abc(Opcode.ADDK, 1, 1, 0), ad(Opcode.LOADK, 3, copy && variant === "different string" ? 2 : 1),
      ad(Opcode.JUMPIFNOTLE, 4, copy ? (variant === "other exit" ? -5 : -7) : 2), 3,
    ];
    const { module } = decode(proto({
      numParams: 5, constants: [{kind: "number", value: 1},
        {kind: "string", value: "m"}, {kind: "string", value: "z"}],
      instructions: [
        ad(Opcode.LOADN, 1, 0), ...packet(false), ad(Opcode.JUMP, 0, 2),
        ad(Opcode.JUMPIF, 0, 3), ad(Opcode.JUMP, 0, 2), ret(), ret(), ...packet(true),
        ad(Opcode.JUMP, 0, -7), ret(),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!, result = shareRepeatParityEntry(p);
    expect(result.instructions.find(i => i.pc === 0)?.opcode).toBe(Opcode.LOADN);
    expect(result.instructions.find(i => i.pc === 1)?.jumpTarget).toBe(variant === "same string" ? 10 : undefined);
    expect(result === p).toBe(variant !== "same string");
  },
);
