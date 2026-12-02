import { expect, it } from "vitest";
import { shareLiteralCounterEntry } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto, ret } from "./helpers.ts";

it.each(["same", "different literal", "different scratch register", "ordinary jump"] as const)(
  "keeps the native poll and distinct setup on both repeat paths (%s)", variant => {
    const { module } = decode(proto({
      numParams: 6,
      instructions: [
        ad(Opcode.LOADN, 0, 0), ad(Opcode.JUMPIF, 4, 4),
        ad(Opcode.LOADN, 2, 1), ad(Opcode.JUMP, 0, 4), ret(), ret(),
        ad(Opcode.LOADN, 1, 4),
        ad(Opcode.LOADN, variant === "different scratch register" ? 3 : 2,
          variant === "different literal" ? 2 : 1),
        abc(Opcode.ADD, 0, 0, 2), ad(Opcode.JUMPIFNOTLT, 0, 2), 5,
        ad(variant === "ordinary jump" ? Opcode.JUMP : Opcode.JUMPBACK, 0, -10),
        abc(Opcode.RETURN, 0, 2, 0),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!;
    const shared = variant === "same", linked = shareLiteralCounterEntry(p);
    expect(linked.instructions.find(i => i.pc === 6)?.rawWord).toBe(ad(Opcode.LOADN, 1, 4));
    expect(linked.instructions.find(i => i.pc === 7)?.jumpTarget).toBe(shared ? 2 : undefined);
    expect(linked.instructions.find(i => i.pc === 11)?.jumpTarget).toBe(2);
    expect(linked === p).toBe(!shared);
  },
);

it.each(["same", "different literal", "different counter", "no poll"] as const)(
  "shares the whole counter packet across first-trip layouts (%s)", variant => {
    const { module } = decode(proto({
      numParams: 6,
      instructions: [
        ad(Opcode.LOADN, 0, 0), ad(Opcode.JUMPIF, 4, 4),
        ad(Opcode.LOADN, 2, 1), abc(Opcode.ADD, 0, 0, 2), ad(Opcode.JUMP, 0, 4), ret(),
        ad(Opcode.LOADN, 1, 4),
        ad(Opcode.LOADN, 2, variant === "different literal" ? 2 : 1),
        abc(Opcode.ADD, variant === "different counter" ? 1 : 0,
          variant === "different counter" ? 1 : 0, 2),
        abc(Opcode.MOVE, 3, 0), ad(Opcode.JUMPIFNOTLT, 0, 2), 5,
        ad(variant === "no poll" ? Opcode.JUMP : Opcode.JUMPBACK, 0, -11),
        abc(Opcode.RETURN, 0, 2, 0),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!;
    const linked = shareLiteralCounterEntry(p), shared = variant === "same";
    expect(linked.instructions.find(i => i.pc === 7)?.jumpTarget).toBe(shared ? 2 : undefined);
    expect(linked.instructions.find(i => i.pc === 12)?.jumpTarget).toBe(2);
    expect(linked === p).toBe(!shared);
  },
);

it.each(["same", "first guard exits", "live bound", "different prefix"] as const)(
  "shares the first repeat test only when it selects its original body (%s)", variant => {
    const { module } = decode(proto({
      numParams: 6,
      instructions: [
        ad(Opcode.JUMPIF, 4, 17), ad(Opcode.LOADN, 0, variant === "first guard exits" ? 1 : 0),
        ad(Opcode.LOADN, 2, 1), abc(Opcode.ADD, 0, 0, 2),
        ad(Opcode.LOADN, 2, variant === "different prefix" ? 8 : 7),
        abc(Opcode.MOVE, 3, variant === "live bound" ? 3 : 5),
        ad(Opcode.JUMPIF, 4, 14), ad(Opcode.JUMPBACK, 0, 0),
        ad(Opcode.LOADN, 2, 1), abc(Opcode.ADD, 0, 0, 2), ad(Opcode.LOADN, 2, 7),
        ad(Opcode.LOADN, 3, 2), ad(Opcode.JUMPIFLE, 3, 8), 0, ad(Opcode.JUMP, 0, -10),
        abc(Opcode.RETURN, 0, 1), abc(Opcode.RETURN, 0, 1), abc(Opcode.RETURN, 0, 1),
        ad(Opcode.LOADN, 0, 0), ad(Opcode.JUMP, 0, -12), abc(Opcode.RETURN, 0, 1),
        abc(Opcode.RETURN, 0, 2),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!;
    const linked = shareLiteralCounterEntry(p), shared = variant === "same";
    expect(linked.instructions.find(i => i.pc === 2)?.jumpTarget).toBe(shared ? 8 : undefined);
    expect(linked.instructions.find(i => i.pc === 7)?.opcode).toBe(Opcode.JUMPBACK);
    expect(linked === p).toBe(!shared);
  },
);
