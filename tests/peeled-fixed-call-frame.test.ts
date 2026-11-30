import {expect,it} from "vitest";
import {buildControlFlowGraph} from "../src/cfg/ControlFlowGraph.ts";
import {normalizeControlFlow} from "../src/decode/NormalizeControlFlow.ts";
import {abc,ad,decode,importConst,Opcode,proto,strings} from "./helpers.ts";

it.each(["same","different import","different receiver","different arguments","open consumer","poll"] as const)(
  "shares a long fixed call entry only if it matches in full (%s)",variant=>{
    const p=(second:boolean)=>{
      const imp=second&&variant==="different import";
      return [
        ad(Opcode.GETIMPORT,5,imp?5:4),imp?0x40300000:0x40000000,ad(Opcode.LOADK,6,1),
        ad(Opcode.LOADN,9,1),ad(Opcode.LOADN,10,second&&variant==="different arguments"?3:2),
        abc(Opcode.NAMECALL,7,second&&variant==="different receiver"?1:0),2,abc(Opcode.CALL,7,4,2),
        abc(Opcode.MOVE,8,4),abc(Opcode.CALL,5,second&&variant==="open consumer"?0:4,1),
      ];
    };
    const {module}=decode(proto({maxStackSize:11,numParams:2,
      constants:[...strings("print","item","sub","warn"),importConst(["print"]),importConst(["warn"])],
      instructions:[
        ad(Opcode.LOADN,2,2),ad(Opcode.LOADN,3,1),ad(Opcode.LOADN,4,1),ad(Opcode.FORNPREP,2,23),...p(false),
        ad(Opcode.FORNLOOP,2,1),ad(Opcode.JUMP,0,11),...p(true),
        ad(variant==="poll"?Opcode.JUMPBACK:Opcode.JUMP,0,-13),
        ad(Opcode.LOADN,5,99),abc(Opcode.LOADNIL,6),abc(Opcode.RETURN,5,3),
      ],
    }));
    const cfg=buildControlFlowGraph(normalizeControlFlow(module).prototypes[module.mainProtoId]!);
    const live=cfg.blocks.filter(b=>!b.unreachable).flatMap(b=>b.instructions);
    expect(live.filter(i=>i.opcode===Opcode.NAMECALL)).toHaveLength(variant==="same"?1:2);
    expect(live.some(i=>i.opcode===Opcode.JUMPBACK)).toBe(variant==="poll");
  },
);
