import {expect, it} from "vitest";
import {buildControlFlowGraph} from "../src/cfg/ControlFlowGraph.ts";
import {normalizeControlFlow} from "../src/decode/NormalizeControlFlow.ts";
import {encodeE} from "../src/decode/Opcode.ts";
import {abc, ad, decode, Opcode, proto} from "./helpers.ts";

it.each(["same","different template slot","observed slot","different continuation","poll"] as const)(
  "shares only the exact nonescaping template before the complete loop tail (%s)", variant=>{
    const leaf=proto({maxStackSize:1,instructions:[abc(Opcode.RETURN,0,1)]});
    const {module}=decode(proto({maxStackSize:6,children:[leaf],
      constants:[{kind:"closure",protoId:0},{kind:"closure",protoId:0}],instructions:[
        ad(Opcode.LOADN,0,0),ad(Opcode.LOADN,1,2),ad(Opcode.LOADN,2,1),ad(Opcode.LOADN,3,1),ad(Opcode.FORNPREP,1,7),
        ad(Opcode.DUPCLOSURE,4,0),ad(Opcode.LOADN,5,5),abc(Opcode.ADD,0,0,5),ad(Opcode.FORNLOOP,1,1),
        encodeE(Opcode.JUMPX,2),ad(Opcode.DUPCLOSURE,4,variant==="different template slot"?1:0),
        ad(variant==="poll"?Opcode.JUMPBACK:Opcode.JUMP,0,variant==="different continuation"?-5:-6),
        variant==="observed slot"?abc(Opcode.RETURN,4,2):ad(Opcode.LOADN,4,99),abc(Opcode.RETURN,0,1),
      ],
    }));
    const cfg=buildControlFlowGraph(normalizeControlFlow(module).prototypes[module.mainProtoId]!);
    const live=cfg.blocks.filter(b=>!b.unreachable).flatMap(b=>b.instructions);
    expect(live.filter(i=>i.opcode===Opcode.DUPCLOSURE)).toHaveLength(variant==="same"?1:2);
    expect(live.some(i=>i.opcode===Opcode.JUMPX)).toBe(true);
    expect(live.some(i=>i.opcode===Opcode.JUMPBACK)).toBe(variant==="poll");
  },
);
