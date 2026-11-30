import { expect, it } from "vitest";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";

it.each(["same", "different operand", "different exit", "interruptible exit"] as const)(
  "shares only exact comparisons leading to the same iterator latch and exit (%s)",
  variant => {
    const {module} = decode(proto({numParams:2,maxStackSize:8,instructions:[
      ad(Opcode.LOADN,2,3),ad(Opcode.LOADN,3,1),ad(Opcode.LOADN,4,1),
      ad(Opcode.FORNPREP,2,11),     // 3 -> 15: skipped iteration
      ad(Opcode.JUMPIF,0,5),       // 4 -> 10
      ad(Opcode.JUMPIF,1,4),       // 5 -> 10
      ad(Opcode.JUMPIFEQ,0,7),variant === "different operand" ? 0 : 1,
      ad(variant === "interruptible exit" ? Opcode.JUMPBACK : Opcode.JUMP,0,variant==="different exit"?6:7),
      abc(Opcode.NOP,0,0,0),
      ad(Opcode.JUMPIFEQ,0,3),1,  // 10 -> 14
      ad(Opcode.JUMP,0,3),        // 12 -> 16
      abc(Opcode.NOP,0,0,0),
      ad(Opcode.FORNLOOP,2,-11),   // 14 -> 4
      abc(Opcode.RETURN,0,1,0),
      ad(Opcode.LOADN,5,8), abc(Opcode.RETURN,5,2,0),
    ]}));
    const normalized=normalizeControlFlow(module).prototypes[module.mainProtoId]!;
    const live=buildControlFlowGraph(normalized).blocks.filter(b=>!b.unreachable).flatMap(b=>b.instructions);
    expect(live.filter(i=>i.opcode===Opcode.JUMPIFEQ)).toHaveLength(variant==="same"?1:2);
    expect(live.some(i=>i.opcode===Opcode.JUMPBACK)).toBe(variant==="interruptible exit");
  },
);
