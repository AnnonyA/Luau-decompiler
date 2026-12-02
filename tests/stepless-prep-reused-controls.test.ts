import { expect, it } from "vitest";
import { foldStepLessLiteralPrep } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto, ret } from "./helpers.ts";

it.each(["one trip", "skipped", "real step", "unknown step"] as const)(
  "distinguishes a later reused numeric slot from a real step (%s)", variant => {
    const { module } = decode(proto({
      numParams: 1, instructions: [
        ad(Opcode.LOADN, 3, variant === "skipped" ? -2 : 4),
        ad(Opcode.LOADN, 4, 1), abc(Opcode.MINUS, 1, 4),
        abc(Opcode.MINUS, 2, variant === "unknown step" ? 0 : 4), ad(Opcode.FORNPREP, 1, 3),
        abc(Opcode.MOVE, 0, 3),
        variant === "real step" ? ad(Opcode.FORNLOOP, 1, -2) : ad(Opcode.JUMP, 0, 1), ret(),
        ad(Opcode.LOADN, 1, 3), ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 3, 1),
        ad(Opcode.FORNPREP, 1, 3), abc(Opcode.MOVE, 0, 3), ad(Opcode.FORNLOOP, 1, -2),
        ad(Opcode.JUMP, 0, 0), abc(Opcode.RETURN, 0, 2),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!, output = foldStepLessLiteralPrep(p);
    const expected = variant === "one trip" ? Opcode.NOP : variant === "skipped" ? Opcode.JUMP : Opcode.FORNPREP;
    expect(output.instructions.find(i => i.pc === 4)?.opcode).toBe(expected);
    expect(output.instructions.find(i => i.pc === 11)?.opcode).toBe(Opcode.FORNPREP);
  },
);

it.each(["scratch multiplication", "unknown control mutation"] as const)(
  "proves a terminal numeric region across intervening scratch arithmetic (%s)", variant => {
    const { module } = decode(proto({
      numParams: 1, instructions: [
        ad(Opcode.LOADN, 3, 1), ad(Opcode.LOADN, 1, 1), ad(Opcode.LOADN, 4, 8),
        variant === "scratch multiplication" ? abc(Opcode.MUL, 4, 4, 4) : abc(Opcode.MUL, 1, 0, 4),
        ad(Opcode.LOADN, 2, 1), ad(Opcode.FORNPREP, 1, 1), abc(Opcode.RETURN, 0, 2), ret(),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!, out = foldStepLessLiteralPrep(p);
    expect(out.instructions.find(i => i.pc === 3)?.opcode).toBe(Opcode.MUL);
    expect(out.instructions.find(i => i.pc === 5)?.opcode).toBe(
      variant === "scratch multiplication" ? Opcode.NOP : Opcode.FORNPREP);
  },
);

it.each(["released window", "owned window", "reachable step"] as const)(
  "keeps real numeric-loop markers and separates a proven register reuse (%s)", variant => {
    const { module } = decode(proto({
      instructions: [
        ad(Opcode.LOADN, 1, 1), ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 3, 1),
        ad(Opcode.FORNPREP, 1, 3), ad(Opcode.LOADN, variant === "owned window" ? 4 : 1, 0),
        ad(Opcode.JUMP, 0, variant === "reachable step" ? 0 : 1), ad(Opcode.FORNLOOP, 1, -3), ret(),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!, result = foldStepLessLiteralPrep(p);
    expect(result.instructions.find(i => i.pc === 3)?.opcode).toBe(
      variant === "released window" ? Opcode.NOP : Opcode.FORNPREP);
    expect(result.instructions.find(i => i.pc === 6)?.opcode).toBe(Opcode.FORNLOOP);
  },
);

it.each(["same slot", "independent slot"] as const)(
  "preserves the global lookup while releasing only a proven obsolete numeric window (%s)", variant => {
    const { module } = decode(proto({
      constants: [{kind: "string", value: "lookup"}],
      instructions: [
        ad(Opcode.LOADN, 1, 3), ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 3, 1),
        ad(Opcode.FORNPREP, 1, 4), abc(Opcode.GETGLOBAL, variant === "same slot" ? 1 : 4), 0,
        ad(Opcode.JUMP, 0, 1), ad(Opcode.FORNLOOP, 1, -4), ret(),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!, result = foldStepLessLiteralPrep(p);
    expect(result.instructions.find(i => i.pc === 3)?.opcode).toBe(
      variant === "same slot" ? Opcode.NOP : Opcode.FORNPREP);
    expect(result.instructions.find(i => i.pc === 4)?.opcode).toBe(Opcode.GETGLOBAL);
    expect(result.instructions.find(i => i.pc === 7)?.opcode).toBe(Opcode.FORNLOOP);
  },
);

it.each(["same reset", "different reset", "dynamic limit"] as const)(
  "separates a later numeric owner after two identical reset paths (%s)", variant => {
    const { module } = decode(proto({
      numParams: 1, instructions: [
        variant === "dynamic limit" ? abc(Opcode.MOVE, 1, 0) : ad(Opcode.LOADN, 1, 3),
        ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 3, 1), ad(Opcode.FORNPREP, 1, 3),
        ad(Opcode.LOADN, 1, 0), ad(Opcode.JUMP, 0, 3), ad(Opcode.FORNLOOP, 1, -3),
        ad(Opcode.LOADN, 1, variant === "different reset" ? 1 : 0), ad(Opcode.JUMP, 0, 0),
        ad(Opcode.LOADN, 1, 2), ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 3, 1),
        ad(Opcode.FORNPREP, 1, 2), ad(Opcode.FORNLOOP, 1, -1), ad(Opcode.JUMP, 0, 0), ret(),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!, result = foldStepLessLiteralPrep(p);
    expect(result.instructions.find(i => i.pc === 3)?.opcode).toBe(
      variant === "same reset" ? Opcode.NOP : Opcode.FORNPREP);
    expect(result.instructions.find(i => i.pc === 13)?.opcode).toBe(Opcode.FORNLOOP);
  },
);
