import { expect, it } from "vitest";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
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
