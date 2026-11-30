import { expect, it } from "vitest";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";

it.each([false, true])("retains the same ordered destinations for inner loop tests (distinct fallback: %s)", distinct => {
  const {module}=decode(proto({numParams:2,maxStackSize:8,instructions:[
    ad(Opcode.LOADN,2,3),ad(Opcode.LOADN,3,1),ad(Opcode.LOADN,4,1),
    ad(Opcode.FORNPREP,2,17),
    ad(Opcode.JUMPIF,0,5),ad(Opcode.JUMPIF,1,4),
    ad(Opcode.JUMPIFEQ,0,7),1,             // PC6 compares and chooses 14 or 8.
    ad(Opcode.JUMP,0,distinct?10:8),abc(Opcode.NOP,0,0,0),
    ad(Opcode.JUMPIFEQ,0,3),1,             // PC10 chooses 14 or 12.
    ad(Opcode.JUMP,0,4),abc(Opcode.NOP,0,0,0),
    ad(Opcode.JUMPIF,0,4),                 // Both choices are inside the loop.
    ad(Opcode.LOADN,5,10),ad(Opcode.JUMP,0,3),
    ad(Opcode.LOADN,5,20),ad(Opcode.JUMP,0,1),
    ad(Opcode.LOADN,5,30),ad(Opcode.FORNLOOP,2,-17),abc(Opcode.RETURN,5,2,0),
  ]}));
  const cfg=buildControlFlowGraph(normalizeControlFlow(module).prototypes[module.mainProtoId]!);
  const live=cfg.blocks.filter(b=>!b.unreachable).flatMap(b=>b.instructions);
  expect(live.filter(i=>i.opcode===Opcode.JUMPIFEQ)).toHaveLength(distinct?2:1);
});
