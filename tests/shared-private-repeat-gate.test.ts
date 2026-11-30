import {expect,it} from "vitest";
import {buildControlFlowGraph} from "../src/cfg/ControlFlowGraph.ts";
import {normalizeControlFlow} from "../src/decode/NormalizeControlFlow.ts";
import {encodeE} from "../src/decode/Opcode.ts";
import {abc,ad,CaptureType,decode,Opcode,proto} from "./helpers.ts";

it.each(["same","different bound","different capture","observable template","additional poll"] as const)(
  "shares both repeat gates only when they reach the same poll and private exit (%s)",variant=>{
    const packet=(second:boolean)=>[
      abc(Opcode.ADDK,2,2,0),ad(Opcode.DUPCLOSURE,3,1),
      abc(Opcode.CAPTURE,CaptureType.VAL,second&&variant==="different capture"?0:1),
      ad(Opcode.LOADN,4,second&&variant==="different bound"?4:3),
    ];
    const leaf=proto({maxStackSize:1,numUpvalues:1,instructions:[abc(Opcode.GETUPVAL,0),abc(Opcode.RETURN,0,2)]});
    const {module}=decode(proto({maxStackSize:5,numParams:2,children:[leaf],
      constants:[{kind:"number",value:1},{kind:"closure",protoId:0}],instructions:[
        ad(Opcode.JUMPIFNOT,0,9),ad(Opcode.LOADN,2,0),...packet(false),ad(Opcode.JUMPIFLE,4,11),2,
        ad(Opcode.JUMPBACK,0,-7),abc(Opcode.NOP,0),ad(Opcode.LOADN,2,0),...packet(true),
        ad(Opcode.JUMPIFLE,4,2),2,variant==="additional poll"?encodeE(Opcode.JUMPX,-10):ad(Opcode.JUMP,0,-10),
        variant==="observable template"?abc(Opcode.MOVE,4,3):ad(Opcode.LOADN,3,0),
        abc(Opcode.RETURN,2,4),
      ],
    }));
    const cfg=buildControlFlowGraph(normalizeControlFlow(module).prototypes[module.mainProtoId]!);
    const live=cfg.blocks.filter(b=>!b.unreachable).flatMap(b=>b.instructions);
    expect(live.filter(i=>i.opcode===Opcode.DUPCLOSURE)).toHaveLength(variant==="same"?1:2);
    expect(live.filter(i=>i.opcode===Opcode.JUMPBACK)).toHaveLength(1);
    expect(live.some(i=>i.opcode===Opcode.JUMPX)).toBe(variant==="additional poll");
  },
);
