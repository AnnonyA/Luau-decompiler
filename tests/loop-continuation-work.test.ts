import { expect, it } from "vitest";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { computePostDominators } from "../src/cfg/Dominators.ts";
import { followOfLoop } from "../src/cfg/Structure.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";

it.each([false, true])(
  "does not confuse the normal loop continuation with a linear early return (branchy alternative: %s)",
  branching => {
    const original = decode(proto({numParams: 2, maxStackSize: 6, instructions: [
      ad(Opcode.JUMPIF, 0, 2),      // 0 -> 1 or 3
      ad(Opcode.LOADN, 2, 1),      // 1: computation on the early return path
      ad(branching ? Opcode.JUMPIF : Opcode.JUMP, 0, 8), // 2 -> 11; branch variant also reaches 3
      ad(Opcode.JUMPIF, 1, 2),      // 3 -> 4 or 6
      ad(Opcode.JUMPBACK, 0, -5),   // 4 -> 0
      abc(Opcode.RETURN, 0, 1, 0), // 5: dead
      ad(Opcode.JUMPIF, 0, 2),      // 6 -> 7 or 9: normal continuation
      ad(Opcode.LOADN, 2, 2),
      abc(Opcode.RETURN, 2, 2, 0),
      ad(Opcode.LOADN, 2, 3),
      abc(Opcode.RETURN, 2, 2, 0),
      abc(Opcode.RETURN, 2, 2, 0),
    ]})).module;
    const cfg = buildControlFlowGraph(original.prototypes[0]!);
    const block = (pc: number) => cfg.blockOfPc.get(pc)!;
    const publicFollow = followOfLoop(cfg, computePostDominators(cfg), {
      kind: "infinite", header: block(0), latch: block(4), blocks: [block(0), block(3), block(4)],
      backEdges: [{from: block(4), to: block(0)}],
    });
    expect(publicFollow).toBe(block(branching ? 1 : 6));
  },
);
