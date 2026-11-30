import { expect, it } from "vitest";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, CaptureType, decode, Opcode, proto, strings } from "./helpers.ts";

it.each(["same", "different capture", "different adjustment", "different destination", "poll"] as const)(
  "shares only the exact REF mutation and ordered guard exits across a branch (%s)", variant => {
    const head = (second: boolean) => [
      ad(Opcode.LOADN, 1, 4), ad(Opcode.NEWCLOSURE, 2, 0),
      abc(Opcode.CAPTURE, CaptureType.REF, second && variant === "different capture" ? 0 : 1, 0),
      abc(Opcode.SUBK, 1, 1, second && variant === "different adjustment" ? 2 : 0),
      ad(Opcode.LOADK, 3, 1),
    ];
    const child = proto({ maxStackSize: 1, numUpvalues: 1, instructions: [
      abc(Opcode.GETUPVAL, 0, 0, 0), abc(Opcode.RETURN, 0, 2, 0),
    ] });
    const { module } = decode(proto({ maxStackSize: 6, numParams: 1, children: [child],
      constants: [{kind:"number",value:-2}, {kind:"number",value:100000}, {kind:"number",value:2}, ...strings("print", "only-first")],
      instructions: [
        ad(Opcode.JUMPIFNOT, 0, 13), abc(Opcode.GETGLOBAL, 4, 0, 0), 3,
        ad(Opcode.LOADK, 5, 4), abc(Opcode.CALL, 4, 2, 1), ...head(false),
        ad(Opcode.JUMPIFLT, 3, 11), 1, abc(Opcode.ADDK, 1, 1, 2), ad(Opcode.JUMP, 0, 8),
        ...head(true), ad(Opcode.JUMPIFLT, 3, variant === "different destination" ? 1 : 2), 1,
        ad(variant === "poll" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -10),
        abc(Opcode.MOVE, 3, 1, 0), abc(Opcode.MOVE, 4, 2, 0), abc(Opcode.CALL, 4, 1, 2),
        abc(Opcode.LOADNIL, 5, 0, 0), abc(Opcode.CLOSEUPVALS, 0, 0, 0), abc(Opcode.RETURN, 3, 4, 0),
      ],
    }));
    const normalized = normalizeControlFlow(module).prototypes[module.mainProtoId]!;
    const live = buildControlFlowGraph(normalized).blocks.filter(b => !b.unreachable).flatMap(b => b.instructions);
    expect(live.filter(i => i.opcode === Opcode.NEWCLOSURE)).toHaveLength(variant === "same" ? 1 : 2);
    expect(live.some(i => i.opcode === Opcode.JUMPBACK)).toBe(variant === "poll");
  },
);
