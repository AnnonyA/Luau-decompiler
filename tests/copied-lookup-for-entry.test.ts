import { expect, it } from "vitest";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { linkNumericStepEntries, normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto, strings } from "./helpers.ts";

it.each(["same", "different field", "different argument", "interruptible adapter"] as const)(
  "keeps distinct callee and indexed argument lookups in a copied for entry (%s)",
  variant => {
    const {module} = decode(proto({numParams:2, maxStackSize:10, constants:strings("registry", "apply", "alternate"),
      instructions:[
        ad(Opcode.LOADN, 2, 3), ad(Opcode.LOADN, 3, 1), ad(Opcode.LOADN, 4, 1),
        ad(Opcode.FORNPREP, 2, 16),          // 3 -> 20
        abc(Opcode.GETGLOBAL, 5, 0, 0), 0,
        abc(Opcode.GETTABLEKS, 5, 5, 0), 1,
        abc(Opcode.MOVE, 6, 0, 0), abc(Opcode.GETTABLE, 7, 1, 4),
        abc(Opcode.CALL, 5, 3, 1),           // 10
        ad(Opcode.FORNLOOP, 2, 1),           // 11 -> 13 or 12
        ad(Opcode.JUMP, 0, 7),
        abc(Opcode.GETGLOBAL, 5, 0, 0), 0,
        abc(Opcode.GETTABLEKS, 5, 5, 0), variant === "different field" ? 2 : 1,
        abc(Opcode.MOVE, 6, 0, 0), abc(Opcode.GETTABLE, 7, variant === "different argument" ? 0 : 1, 4),
        ad(variant === "interruptible adapter" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -10),
        abc(Opcode.RETURN, 0, 2, 0),
      ],
    }));
    const normalized = normalizeControlFlow(module).prototypes[module.mainProtoId]!;
    const instructions = buildControlFlowGraph(normalized).blocks.filter(block => !block.unreachable)
      .flatMap(block => block.instructions);
    expect(instructions.filter(i => i.opcode === Opcode.GETTABLEKS)).toHaveLength(variant === "same" ? 1 : 2);
    expect(instructions.filter(i => i.opcode === Opcode.CALL)).toHaveLength(1);
    expect(instructions.some(i => i.opcode === Opcode.JUMPBACK)).toBe(variant === "interruptible adapter");
  },
);

it.each(["same", "different result", "different iterator", "interruptible adapter"] as const)(
  "relinks separate calls only when their complete effects reach the same numeric step (%s)", variant => {
    const packet = (copy: boolean) => [
      abc(Opcode.GETGLOBAL, 5), 0, abc(Opcode.GETTABLEKS, 5, 5), 1,
      abc(Opcode.MOVE, 6, 0), abc(Opcode.GETTABLE, 7, 1,
        copy && variant === "different iterator" ? 3 : 4),
      abc(Opcode.CALL, 5, 3, copy && variant === "different result" ? 2 : 1),
    ];
    const { module } = decode(proto({
      numParams: 2, constants: strings("registry", "apply"),
      instructions: [
        ad(Opcode.LOADN, 2, 3), ad(Opcode.LOADN, 3, 1), ad(Opcode.LOADN, 4, 1),
        ad(Opcode.FORNPREP, 2, 17), ...packet(false), ad(Opcode.FORNLOOP, 2, 1),
        ad(Opcode.JUMP, 0, 8), ...packet(true),
        ad(variant === "interruptible adapter" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -10),
        abc(Opcode.RETURN, 0, 2),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!;
    const linked = linkNumericStepEntries(p, module.prototypes);
    expect(linked.instructions.find(i => i.opcode === Opcode.FORNLOOP)?.jumpTarget)
      .toBe(variant === "same" ? 4 : 13);
    expect(linked === p).toBe(variant !== "same");
  },
);

it.each(["same", "different lookup", "different destination", "poll"] as const)(
  "reuses a first-trip selector only when both lanes repeat the exact indexed read (%s)", variant => {
    const { module } = decode(proto({ numParams: 3, maxStackSize: 8, instructions: [
      ad(Opcode.LOADN, 3, 3), ad(Opcode.LOADN, 4, 1), ad(Opcode.LOADN, 5, 1),
      ad(Opcode.FORNPREP, 3, 8), // 3 -> 12 (exhaustion)
      ad(Opcode.JUMPIF, 0, 2), // 4 -> 7 or 5
      abc(Opcode.GETTABLE, 6, variant === "different lookup" ? 2 : 1, 5),
      ad(variant === "poll" ? Opcode.JUMPBACK : Opcode.JUMP, 0, variant === "different destination" ? 3 : 2),
      abc(Opcode.GETTABLE, 6, 1, 5),
      ad(Opcode.JUMP, 0, 0),
      abc(Opcode.SETTABLE, 6, 2, 5),
      ad(Opcode.FORNLOOP, 3, -4), // 10 -> 7 or 11
      ad(Opcode.JUMP, 0, 0),
      abc(Opcode.RETURN, 2, 2),
    ] }));
    const original = module.prototypes[module.mainProtoId]!;
    const linked = linkNumericStepEntries(original, module.prototypes);
    expect(linked.instructions.find(i => i.opcode === Opcode.FORNLOOP)?.jumpTarget)
      .toBe(variant === "same" ? 4 : 7);
    expect(linked === original).toBe(variant !== "same");
  },
);
