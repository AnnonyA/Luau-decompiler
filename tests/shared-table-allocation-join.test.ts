import {expect, it} from "vitest";
import {buildControlFlowGraph} from "../src/cfg/ControlFlowGraph.ts";
import {normalizeControlFlow} from "../src/decode/NormalizeControlFlow.ts";
import {abc, ad, decode, Opcode, proto, strings} from "./helpers.ts";

it.each(["same","different shape","different key","observed before construction","poll"] as const)(
  "shares a table suffix only when its shape and common constructor agree (%s)", variant=>{
    const allocation=(second:boolean)=>[
      abc(Opcode.NEWTABLE,2,1),second&&variant==="different shape"?5:4,
      ad(Opcode.LOADK,3,second&&variant==="different key"?4:2),
    ];
    const {module}=decode(proto({maxStackSize:9,numParams:2,constants:strings("print","only-first","entry","keyed","other"),instructions:[
      ad(Opcode.JUMPIFNOT,0,8),abc(Opcode.GETGLOBAL,6),0,ad(Opcode.LOADK,7,1),abc(Opcode.CALL,6,2,1),
      ...allocation(false),ad(variant==="poll"?Opcode.JUMPBACK:Opcode.JUMP,0,3),...allocation(true),
      ad(Opcode.LOADK,4,3),variant==="observed before construction"?abc(Opcode.GETTABLEN,5,2,0):abc(Opcode.NOP,0),
      abc(Opcode.SETTABLE,4,2,3),ad(Opcode.LOADN,3,100),ad(Opcode.LOADN,4,200),abc(Opcode.SETLIST,2,3,3),1,
      abc(Opcode.MOVE,3,1),abc(Opcode.CALL,3,1,0),abc(Opcode.SETLIST,2,3,0),3,abc(Opcode.RETURN,2,2),
    ]}));
    const cfg=buildControlFlowGraph(normalizeControlFlow(module).prototypes[module.mainProtoId]!);
    const live=cfg.blocks.filter(b=>!b.unreachable).flatMap(b=>b.instructions);
    expect(live.filter(i=>i.opcode===Opcode.NEWTABLE)).toHaveLength(variant==="same"?1:2);
    expect(live.some(i=>i.opcode===Opcode.JUMPBACK)).toBe(variant==="poll");
  },
);
