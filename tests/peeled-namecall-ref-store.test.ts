import {expect, it} from "vitest";
import {buildControlFlowGraph} from "../src/cfg/ControlFlowGraph.ts";
import {normalizeControlFlow} from "../src/decode/NormalizeControlFlow.ts";
import {abc, ad, CaptureType, decode, Opcode, proto, strings} from "./helpers.ts";

it.each(["same","different receiver","different method","different call arity","poll"] as const)(
  "shares an exact NAMECALL and CALL packet (%s)", variant=>{
    const packet=(second:boolean)=>[
      abc(Opcode.NAMECALL,5,second&&variant==="different receiver"?1:0),
      second&&variant==="different method"?1:0,abc(Opcode.CALL,5,2,second&&variant==="different call arity"?3:2),
    ];
    const {module}=decode(proto({maxStackSize:7,numParams:1,constants:strings("len","reverse"),instructions:[
      ad(Opcode.LOADN,1,0),ad(Opcode.LOADN,2,2),ad(Opcode.LOADN,3,1),ad(Opcode.LOADN,4,1),ad(Opcode.FORNPREP,2,10),
      ...packet(false),abc(Opcode.ADD,1,1,5),ad(Opcode.FORNLOOP,2,1),ad(Opcode.JUMP,0,4),
      ...packet(true),ad(variant==="poll"?Opcode.JUMPBACK:Opcode.JUMP,0,-7),abc(Opcode.LOADNIL,2),abc(Opcode.RETURN,1,3),
    ]}));
    const cfg=buildControlFlowGraph(normalizeControlFlow(module).prototypes[module.mainProtoId]!);
    const live=cfg.blocks.filter(b=>!b.unreachable).flatMap(b=>b.instructions);
    expect(live.filter(i=>i.opcode===Opcode.NAMECALL)).toHaveLength(variant==="same"?1:2);
    expect(live.some(i=>i.opcode===Opcode.JUMPBACK)).toBe(variant==="poll");
  },
);
it.each(["same","different constant","different captured cell","different table"] as const)(
  "keeps exact multiply, fresh REF and store effects on the iterator entry (%s)", variant=>{
    const packet=(second:boolean)=>[
      abc(Opcode.MULK,5,4,second&&variant==="different constant"?1:0),
      ad(Opcode.NEWCLOSURE,6,0),abc(Opcode.CAPTURE,CaptureType.REF,second&&variant==="different captured cell"?0:5),
      abc(Opcode.SETTABLE,6,second&&variant==="different table"?0:1,4),
    ];
    const child=proto({maxStackSize:1,numUpvalues:1,instructions:[abc(Opcode.GETUPVAL,0),abc(Opcode.RETURN,0,2)]});
    const {module}=decode(proto({maxStackSize:7,numParams:2,children:[child],
      constants:[{kind:"number",value:10},{kind:"number",value:20}],instructions:[
        ad(Opcode.LOADN,2,2),ad(Opcode.LOADN,3,1),ad(Opcode.LOADN,4,1),ad(Opcode.FORNPREP,2,12),
        ...packet(false),abc(Opcode.CLOSEUPVALS,5),ad(Opcode.FORNLOOP,2,1),ad(Opcode.JUMP,0,5),
        ...packet(true),ad(Opcode.JUMP,0,-8),abc(Opcode.CLOSEUPVALS,0),abc(Opcode.RETURN,0,1),
      ],
    }));
    const cfg=buildControlFlowGraph(normalizeControlFlow(module).prototypes[module.mainProtoId]!);
    const live=cfg.blocks.filter(b=>!b.unreachable).flatMap(b=>b.instructions);
    expect(live.filter(i=>i.opcode===Opcode.NEWCLOSURE)).toHaveLength(variant==="same"?1:2);
  },
);
