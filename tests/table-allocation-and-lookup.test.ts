import {expect,it} from "vitest";
import {buildControlFlowGraph} from "../src/cfg/ControlFlowGraph.ts";
import {normalizeControlFlow} from "../src/decode/NormalizeControlFlow.ts";
import {abc,ad,decode,Opcode,proto,strings} from "./helpers.ts";

it.each(["same","different lookup","different array shape","observed before list","poll"] as const)(
  "shares exactly the same allocation and environment lookup before the open list (%s)",variant=>{
    const init=(second:boolean)=>[
      abc(Opcode.NEWTABLE,2),second&&variant==="different array shape"?4:3,
      abc(Opcode.GETGLOBAL,3),second&&variant==="different lookup"?5:2,
    ];
    const {module}=decode(proto({maxStackSize:8,numParams:1,constants:strings("print","only-first","string","byte","abc","table"),instructions:[
      ad(Opcode.JUMPIFNOT,0,9),abc(Opcode.GETGLOBAL,6),0,ad(Opcode.LOADK,7,1),abc(Opcode.CALL,6,2,1),
      ...init(false),ad(variant==="poll"?Opcode.JUMPBACK:Opcode.JUMP,0,4),...init(true),
      variant==="observed before list"?abc(Opcode.GETTABLEN,7,2,0):abc(Opcode.NOP,0),
      abc(Opcode.GETTABLEKS,3,3),3,ad(Opcode.LOADK,4,4),ad(Opcode.LOADN,5,1),ad(Opcode.LOADN,6,3),
      abc(Opcode.CALL,3,4,0),abc(Opcode.SETLIST,2,3,0),1,abc(Opcode.RETURN,2,2),
    ]}));
    const cfg=buildControlFlowGraph(normalizeControlFlow(module).prototypes[module.mainProtoId]!);
    const live=cfg.blocks.filter(b=>!b.unreachable).flatMap(b=>b.instructions);
    expect(live.filter(i=>i.opcode===Opcode.NEWTABLE)).toHaveLength(variant==="same"?1:2);
    expect(live.some(i=>i.opcode===Opcode.JUMPBACK)).toBe(variant==="poll");
  },
);
