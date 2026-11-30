import { expect, it } from "vitest";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto, strings } from "./helpers.ts";

it.each(["same", "different receiver", "different method", "different argument", "interruptible adapter"] as const)(
  "keeps method lookup and argument ordering for copied iterator calls (%s)", variant => {
    const {module}=decode(proto({numParams:2,maxStackSize:14,constants:strings("next", "other"),instructions:[
      ad(Opcode.LOADN,2,3),ad(Opcode.LOADN,3,1),ad(Opcode.LOADN,4,1),
      ad(Opcode.FORNPREP,2,18),           // 3 -> 22
      abc(Opcode.MOVE,7,4,0), abc(Opcode.MOVE,8,2,0),
      abc(Opcode.NAMECALL,5,1,0),0,abc(Opcode.CALL,5,4,2),
      abc(Opcode.GETTABLE,9,0,5),abc(Opcode.GETTABLE,10,0,4),
      abc(Opcode.SETTABLE,9,0,4),abc(Opcode.SETTABLE,10,0,5),
      ad(Opcode.FORNLOOP,2,1),           // 13 -> 15 or 14
      ad(Opcode.JUMP,0,7),
      abc(Opcode.MOVE,7,4,0),abc(Opcode.MOVE,8,variant==="different argument"?3:2,0),
      abc(Opcode.NAMECALL,5,variant==="different receiver"?0:1,0),variant==="different method"?1:0,
      abc(Opcode.CALL,5,4,2),ad(variant==="interruptible adapter"?Opcode.JUMPBACK:Opcode.JUMP,0,-12),
      abc(Opcode.NOP,0,0,0),abc(Opcode.RETURN,0,2,0),
    ]}));
    const cfg = buildControlFlowGraph(normalizeControlFlow(module).prototypes[module.mainProtoId]!);
    const live=cfg.blocks.filter(b=>!b.unreachable).flatMap(b=>b.instructions);
    expect(live.filter(i=>i.opcode===Opcode.NAMECALL)).toHaveLength(variant==="same"?1:2);
    expect(live.filter(i=>i.opcode===Opcode.SETTABLE)).toHaveLength(2);
    expect(live.some(i=>i.opcode===Opcode.JUMPBACK)).toBe(variant==="interruptible adapter");
  },
);
