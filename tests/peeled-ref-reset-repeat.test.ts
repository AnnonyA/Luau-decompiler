import { expect, it } from "vitest";
import { shareRefResetRepeat } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, CaptureType, decode, Opcode, proto, ret } from "./helpers.ts";

it.each(["same", "different cell", "different initializer", "different adjust", "interrupt"] as const)(
  "keeps each activation's close and reuses only an exact REF reset (%s)", variant => {
    const { module } = decode(proto({
      children: [proto({numUpvalues: 1, instructions: [abc(Opcode.GETUPVAL, 0, 0), abc(Opcode.RETURN, 0, 2)]})],
      constants: [{kind: "number", value: 1}, {kind: "number", value: 0.5}],
      instructions: [
        ad(Opcode.LOADN, 0, 0), abc(Opcode.ADDK, 0, 0, 0), ad(Opcode.LOADN, 1, -1),
        ad(Opcode.NEWCLOSURE, 2, 0), abc(Opcode.CAPTURE, CaptureType.REF, 1, 0),
        abc(Opcode.SUBK, 1, 1, 1), ad(Opcode.LOADN, 3, 3), ad(Opcode.JUMPIFLE, 3, 8), 0,
        abc(Opcode.CLOSEUPVALS, variant === "different cell" ? 2 : 1, 0, 0),
        abc(Opcode.ADDK, 0, 0, 0), ad(Opcode.LOADN, 1, variant === "different initializer" ? -2 : -1),
        ad(Opcode.NEWCLOSURE, 2, 0), abc(Opcode.CAPTURE, CaptureType.REF, 1, 0),
        abc(Opcode.SUBK, 1, 1, variant === "different adjust" ? 0 : 1),
        ad(variant === "interrupt" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -10),
        abc(Opcode.CLOSEUPVALS, 1, 0, 0), ret(),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!;
    const linked = shareRefResetRepeat(p, module.prototypes);
    expect(linked.instructions.find(i => i.pc === 9)?.opcode).toBe(Opcode.CLOSEUPVALS);
    expect(linked.instructions.find(i => i.pc === 10)?.jumpTarget).toBe(variant === "same" ? 1 : undefined);
    expect(linked === p).toBe(variant !== "same");
  },
);

it.each(["same", "different cell", "different length source", "interrupt"] as const)(
  "shares the initialization before opening a distinct new capture cell (%s)", variant => {
    const packet = (table: number) => [
      abc(Opcode.ADDK, 0, 0, 0), abc(Opcode.MULK, 1, 0, 1),
      abc(Opcode.LENGTH, 3, table), abc(Opcode.ADDK, 3, 3, 0),
    ];
    const { module } = decode(proto({
      numParams: 5,
      children: [proto({numUpvalues: 1, instructions: [abc(Opcode.GETUPVAL, 0, 0), abc(Opcode.RETURN, 0, 2)]})],
      constants: [{kind: "number", value: 1}, {kind: "number", value: 2}],
      instructions: [
        ad(Opcode.LOADN, 0, 0), ...packet(4),
        ad(Opcode.NEWCLOSURE, 6, 0), abc(Opcode.CAPTURE, CaptureType.REF, 1),
        ad(Opcode.JUMPIF, 2, 6), abc(Opcode.CLOSEUPVALS, variant === "different cell" ? 2 : 1),
        ...packet(variant === "different length source" ? 5 : 4),
        ad(variant === "interrupt" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -9),
        abc(Opcode.CLOSEUPVALS, 1), ret(),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!;
    const output = shareRefResetRepeat(p, module.prototypes);
    expect(output.instructions.find(i => i.pc === 8)?.opcode).toBe(Opcode.CLOSEUPVALS);
    expect(output.instructions.find(i => i.pc === 9)?.jumpTarget).toBe(variant === "same" ? 1 : undefined);
    expect(output === p).toBe(variant !== "same");
  },
);

it.each(["same", "different cell", "different factor", "interrupt"] as const)(
  "restarts materialized REF arithmetic without sharing the old cell (%s)", variant => {
    const packet = (factor: number) => [
      ad(Opcode.LOADK, 1, 0), abc(Opcode.ADD, 0, 0, 1),
      ad(Opcode.LOADK, 4, factor), abc(Opcode.MUL, 1, 0, 4),
    ];
    const { module } = decode(proto({
      numParams: 4,
      children: [proto({numUpvalues: 1, instructions: [abc(Opcode.GETUPVAL, 0, 0), abc(Opcode.RETURN, 0, 2)]})],
      constants: [{kind: "number", value: 1}, {kind: "number", value: 2}, {kind: "number", value: 3}],
      instructions: [
        ad(Opcode.LOADN, 0, 0), ...packet(1),
        abc(Opcode.LENGTH, 3, 2), ad(Opcode.NEWCLOSURE, 6, 0), abc(Opcode.CAPTURE, CaptureType.REF, 1),
        ad(Opcode.JUMPIF, 3, 6), abc(Opcode.CLOSEUPVALS, variant === "different cell" ? 2 : 1),
        ...packet(variant === "different factor" ? 2 : 1),
        ad(variant === "interrupt" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -10),
        abc(Opcode.CLOSEUPVALS, 1), ret(),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!;
    const output = shareRefResetRepeat(p, module.prototypes);
    expect(output.instructions.find(i => i.pc === 9)?.opcode).toBe(Opcode.CLOSEUPVALS);
    expect(output.instructions.find(i => i.pc === 10)?.jumpTarget).toBe(variant === "same" ? 1 : undefined);
    expect(output === p).toBe(variant !== "same");
  },
);
