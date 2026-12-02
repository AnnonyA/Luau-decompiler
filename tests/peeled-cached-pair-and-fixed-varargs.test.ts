import { expect, it } from "vitest";
import { linkNumericStepEntries } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, CaptureType, decode, Opcode, proto, ret } from "./helpers.ts";

it.each(["same", "different capture", "different slot", "escaped value"] as const)(
  "only relinks exact unobserved cached closure pairs (%s)", variant => {
    const packet = (copy: boolean) => [
      ad(Opcode.DUPCLOSURE, 4, 0),
      abc(Opcode.CAPTURE, CaptureType.VAL, copy && variant === "different capture" ? 2 : 0),
      ad(Opcode.DUPCLOSURE, 5, copy && variant === "different slot" ? 2 : 1),
    ];
    const { module } = decode(proto({
      numParams: 1, children: [proto({numUpvalues: 1, instructions: [ret()]}), proto({instructions: [ret()]})],
      constants: [{kind: "closure", protoId: 0}, {kind: "closure", protoId: 1}, {kind: "closure", protoId: 1}],
      instructions: [
        ad(Opcode.LOADN, 1, 3), ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 3, 1),
        ad(Opcode.FORNPREP, 1, 9), ...packet(false), ad(Opcode.FORNLOOP, 1, 1),
        ad(Opcode.JUMP, 0, 4), ...packet(true), ad(Opcode.JUMP, 0, -6),
        variant === "escaped value" ? abc(Opcode.RETURN, 4, 2) : ret(),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!, linked = linkNumericStepEntries(p, module.prototypes);
    expect(linked.instructions.find(i => i.pc === 7)?.jumpTarget).toBe(variant === "same" ? 4 : 9);
    expect(linked === p).toBe(variant !== "same");
  },
);

it.each(["same", "different count", "open pack", "interrupt"] as const)(
  "never changes the arity or route of a repeated fixed vararg read (%s)", variant => {
    const { module } = decode(proto({
      numParams: 1, isVararg: true, instructions: [
        abc(Opcode.PREPVARARGS, 1), ad(Opcode.LOADN, 1, 3), ad(Opcode.LOADN, 2, 1),
        ad(Opcode.LOADN, 3, 1), ad(Opcode.FORNPREP, 1, 8),
        abc(Opcode.GETVARARGS, 4, 4), abc(Opcode.MOVE, 0, 4), ad(Opcode.FORNLOOP, 1, 1),
        ad(Opcode.JUMP, 0, 4), abc(Opcode.GETVARARGS, 4, variant === "different count" ? 3 : variant === "open pack" ? 0 : 4),
        ad(variant === "interrupt" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -5), ret(), ret(),
        abc(Opcode.RETURN, 0, 2),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!, linked = linkNumericStepEntries(p, module.prototypes);
    expect(linked.instructions.find(i => i.pc === 7)?.jumpTarget).toBe(variant === "same" ? 5 : 9);
    expect(linked === p).toBe(variant !== "same");
  },
);

it.each(["same pair", "different count", "different cache", "interrupt"] as const)(
  "reuses a fixed variadic read and the same closure cache slot before a numeric step (%s)", variant => {
    const {module} = decode(proto({
      isVararg: true, children: [proto({instructions: [ret()]})],
      constants: [{kind: "closure", protoId: 0}, {kind: "closure", protoId: 0}],
      instructions: [
        abc(Opcode.PREPVARARGS, 0), ad(Opcode.LOADN, 1, 2), ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 3, 1),
        ad(Opcode.FORNPREP, 1, 7),
        abc(Opcode.GETVARARGS, 4, 2), ad(Opcode.DUPCLOSURE, 5, 0),
        ad(Opcode.FORNLOOP, 1, 1), ad(Opcode.JUMP, 0, 3),
        abc(Opcode.GETVARARGS, 4, variant === "different count" ? 3 : 2),
        ad(Opcode.DUPCLOSURE, 5, variant === "different cache" ? 1 : 0),
        ad(variant === "interrupt" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -5), ret(),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!, result = linkNumericStepEntries(p, module.prototypes);
    expect(result.instructions.find(i => i.pc === 7)?.jumpTarget).toBe(variant === "same pair" ? 5 : 9);
    expect(result === p).toBe(variant !== "same pair");
  },
);
