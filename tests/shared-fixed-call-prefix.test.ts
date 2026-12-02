import { expect, it } from "vitest";
import { shareCallSetupPrefix } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, importConst, Opcode, proto, ret, strings } from "./helpers.ts";

it.each(["same", "different callee", "different argument", "extra effect"] as const)(
  "shares only the exact fixed call setup reaching the same tail (%s)", variant => {
    const { module } = decode(proto({
      numParams: 6,
      constants: [...strings("out", "other", "first", "different"), importConst(["out"]), importConst(["other"])],
      instructions: [
        ad(Opcode.JUMPIF, 4, 5),
        ad(Opcode.GETIMPORT, 0, 4), 0x40000000,
        ad(Opcode.LOADK, 1, 2), ad(Opcode.JUMP, 0, 4), ret(),
        ad(Opcode.GETIMPORT, 0, variant === "different callee" ? 5 : 4),
        variant === "different callee" ? 0x40100000 : 0x40000000,
        ad(Opcode.LOADK, 1, variant === "different argument" ? 3 : 2),
        variant === "extra effect" ? abc(Opcode.CALL, 5, 1, 1) : abc(Opcode.MOVE, 2, 5),
        abc(Opcode.CALL, 0, 3, 1), ret(),
      ],
    }));
    const original = module.prototypes[module.mainProtoId]!;
    const result = shareCallSetupPrefix(original), shared = variant === "same";
    expect(result.instructions.find(i => i.pc === 1)?.opcode).toBe(shared ? Opcode.JUMP : Opcode.GETIMPORT);
    expect(result.instructions.find(i => i.pc === 1)?.jumpTarget).toBe(shared ? 6 : undefined);
    expect(result.instructions.find(i => i.pc === 2)?.opcode).toBe(shared ? Opcode.NOP : undefined);
    expect(result === original).toBe(!shared);
  },
);

it.each(["same", "different global", "fixed producer", "overlap"] as const)(
  "joins two explicit open-call entries only with the original dynamic top (%s)", variant => {
    const { module } = decode(proto({
      numParams: 1, isVararg: true,
      constants: strings("out", "other", "first"),
      instructions: [
        abc(Opcode.PREPVARARGS, 1), ad(Opcode.JUMPIF, 0, 4),
        abc(Opcode.GETGLOBAL, 1), 0, ad(Opcode.LOADK, 2, 2), ad(Opcode.JUMP, 0, 5),
        abc(Opcode.GETGLOBAL, 1), variant === "different global" ? 1 : 0,
        ad(Opcode.LOADK, 2, 2), ad(Opcode.JUMP, 0, 1), ret(),
        abc(Opcode.GETVARARGS, variant === "overlap" ? 2 : 3, variant === "fixed producer" ? 2 : 0),
        abc(Opcode.CALL, 1, 0, 1), ret(),
      ],
    }));
    const original = module.prototypes[module.mainProtoId]!;
    const result = shareCallSetupPrefix(original);
    const shared = variant === "same";
    expect(result.instructions.find(i => i.pc === 6)?.opcode).toBe(shared ? Opcode.JUMP : Opcode.GETGLOBAL);
    expect(result.instructions.find(i => i.pc === 6)?.jumpTarget).toBe(shared ? 2 : undefined);
    expect(result === original).toBe(!shared);
  },
);

it.each(["same", "different lookup", "different leading arg", "interrupt"] as const)(
  "only unifies split prefixes when every reaching lookup agrees (%s)", variant => {
    const { module } = decode(proto({
      numParams: 5, constants: strings("out", "other", "first", "different"),
      instructions: [
        ad(Opcode.JUMPIF, 0, 5),
        abc(Opcode.GETGLOBAL, 1), 0, ad(Opcode.LOADK, 2, 2), ad(Opcode.JUMP, 0, 13), ret(),
        ad(Opcode.JUMPIF, 4, 6),
        abc(Opcode.GETGLOBAL, 1), variant === "different lookup" ? 1 : 0,
        ad(variant === "interrupt" ? Opcode.JUMPBACK : Opcode.JUMP, 0, 5), ret(), ret(), ret(),
        abc(Opcode.GETGLOBAL, 1), 0, ad(Opcode.LOADK, 2, variant === "different leading arg" ? 3 : 2),
        ad(Opcode.JUMP, 0, 1), ret(), abc(Opcode.CALL, 1, 2, 1), ret(),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!;
    const linked = shareCallSetupPrefix(p), shared = variant === "same";
    expect(linked.instructions.find(i => i.pc === 1)?.jumpTarget).toBe(shared ? 13 : undefined);
    expect(linked.instructions.find(i => i.pc === 7)?.jumpTarget).toBe(shared ? 13 : undefined);
    expect(linked === p).toBe(!shared);
  },
);
