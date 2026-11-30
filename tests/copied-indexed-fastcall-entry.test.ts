import { expect, it } from "vitest";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, importConst, Opcode, proto, strings } from "./helpers.ts";

it.each(["same", "different lookup", "different fallback", "different builtin", "interruptible"] as const)(
  "keeps the whole indexed FASTCALL2 entry aligned with its numeric step (%s)", variant => {
    const importArgs = 0x80000400;
    const {module}=decode(proto({numParams:2,maxStackSize:10,constants:[...strings("table","insert"),importConst(["table","insert"])],
      instructions:[
        ad(Opcode.LOADN,2,3),ad(Opcode.LOADN,3,1),ad(Opcode.LOADN,4,1),
        ad(Opcode.FORNPREP,2,18),       // 3 -> 22
        abc(Opcode.GETTABLE,7,0,4),abc(Opcode.FASTCALL2,52,1,4),7,
        abc(Opcode.MOVE,6,1,0),ad(Opcode.GETIMPORT,5,2),importArgs,abc(Opcode.CALL,5,3,1),
        abc(Opcode.NOP,0,0,0),ad(Opcode.FORNLOOP,2,1),ad(Opcode.JUMP,0,8),
        abc(Opcode.GETTABLE,7,variant==="different lookup"?1:0,4),
        abc(Opcode.FASTCALL2,variant==="different builtin"?51:52,1,4),7,
        abc(Opcode.MOVE,6,variant==="different fallback"?0:1,0),
        ad(Opcode.GETIMPORT,5,2),importArgs,abc(Opcode.CALL,5,3,1),
        ad(variant==="interruptible"?Opcode.JUMPBACK:Opcode.JUMP,0,-10),abc(Opcode.RETURN,1,2,0),
      ],
    }));
    const cfg=buildControlFlowGraph(normalizeControlFlow(module).prototypes[module.mainProtoId]!);
    const live=cfg.blocks.filter(b=>!b.unreachable).flatMap(b=>b.instructions);
    expect(live.filter(i=>i.opcode===Opcode.FASTCALL2)).toHaveLength(variant==="same"?1:2);
    expect(live.some(i=>i.opcode===Opcode.JUMPBACK)).toBe(variant==="interruptible");
  },
);
