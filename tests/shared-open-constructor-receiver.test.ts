import { expect, it } from "vitest";
import { factorPrivateConstructorArms } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto, ret, strings } from "./helpers.ts";

it.each(["same", "different receiver", "different allocation", "observed table"] as const)(
  "only joins private constructor entries with the same receiver setup (%s)", variant => {
    const { module } = decode(proto({
      numParams: 1, constants: strings("a", "b", "sub"),
      instructions: [
        ad(Opcode.JUMPIF, 0, 5),
        abc(Opcode.NEWTABLE, 2), 1, ad(Opcode.LOADK, 3, 0), ad(Opcode.JUMP, 0, 4), ret(),
        abc(Opcode.NEWTABLE, 2), variant === "different allocation" ? 2 : 1,
        ad(Opcode.LOADK, 3, variant === "different receiver" ? 1 : 0),
        variant === "observed table" ? abc(Opcode.MOVE, 5, 2) : ad(Opcode.LOADN, 5, 1),
        ad(Opcode.LOADN, 6, 1), abc(Opcode.NAMECALL, 3, 3), 2,
        abc(Opcode.CALL, 3, 4, 0), abc(Opcode.SETLIST, 2, 3, 0), 1,
        abc(Opcode.RETURN, 2, 2),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!;
    const linked = factorPrivateConstructorArms(p), shared = variant === "same";
    expect(linked.instructions.find(i => i.pc === 1)?.jumpTarget).toBe(shared ? 6 : undefined);
    expect(linked === p).toBe(!shared);
  },
);

it.each(["same", "different field", "observed before append"] as const)(
  "keeps a copied constructor open through a fixed prefix and multret append (%s)", variant => {
    const { module } = decode(proto({
      numParams: 6, constants: strings("string", "len", "a", "byte"),
      instructions: [
        ad(Opcode.JUMPIF, 0, 9),
        abc(Opcode.NEWTABLE, 2), 2, abc(Opcode.GETGLOBAL, 3), 0,
        abc(Opcode.GETTABLEKS, 3, 3), 1, ad(Opcode.LOADK, 4, 2), ad(Opcode.JUMP, 0, 8), ret(),
        abc(Opcode.NEWTABLE, 2), 2, abc(Opcode.GETGLOBAL, 3), 0,
        abc(Opcode.GETTABLEKS, 3, 3), variant === "different field" ? 3 : 1,
        ad(Opcode.LOADK, 4, 2), abc(Opcode.CALL, 3, 2, 2),
        abc(Opcode.SETLIST, 2, 3, 2), 1,
        abc(Opcode.MOVE, 3, variant === "observed before append" ? 2 : 5),
        abc(Opcode.CALL, 3, 1, 0), abc(Opcode.SETLIST, 2, 3, 0), 2,
        abc(Opcode.RETURN, 2, 2),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!;
    const result = factorPrivateConstructorArms(p), shared = variant === "same";
    expect(result.instructions.find(i => i.pc === 1)?.jumpTarget).toBe(shared ? 10 : undefined);
    expect(result === p).toBe(!shared);
  },
);

it.each(["same fixed fields", "different fixed field", "different method"] as const)(
  "factors the complete setup for two fixed fields and an open tail (%s)", variant => {
    const packet = (right: boolean) => [
      abc(Opcode.NEWTABLE, 1), 3, ad(Opcode.LOADK, 3, 3),
      ad(Opcode.LOADK, 4, right && variant === "different fixed field" ? 5 : 4),
      abc(Opcode.GETGLOBAL, 5), 0,
      abc(Opcode.GETTABLEKS, 5, 5), right && variant === "different method" ? 5 : 1,
      ad(Opcode.LOADK, 6, 2),
    ];
    const { module } = decode(proto({
      numParams: 1, constants: strings("string", "len", "abc", "one", "two", "byte"),
      instructions: [
        ad(Opcode.JUMPIF, 0, 11), ...packet(false), ad(Opcode.JUMP, 0, 10), ret(),
        ...packet(true), abc(Opcode.CALL, 5, 2, 0), abc(Opcode.SETLIST, 1, 3, 0), 1,
        abc(Opcode.RETURN, 1, 2),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!, output = factorPrivateConstructorArms(p);
    expect(output.instructions.find(i => i.pc === 1)?.jumpTarget).toBe(variant === "same fixed fields" ? 12 : undefined);
    expect(output === p).toBe(variant !== "same fixed fields");
  },
);
