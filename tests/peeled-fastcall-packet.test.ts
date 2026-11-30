import {expect, it} from "vitest";
import {buildControlFlowGraph} from "../src/cfg/ControlFlowGraph.ts";
import {normalizeControlFlow} from "../src/decode/NormalizeControlFlow.ts";
import {BuiltinFunction} from "../src/decode/Opcode.ts";
import {abc, ad, decode, importConst, Opcode, proto, strings} from "./helpers.ts";

it.each(["same","different builtin","different auxiliary operand","different fallback","different result boundary","poll"] as const)(
  "shares a peeled fastcall only when the entire bytecode packet matches (%s)", variant=>{
    const packet=(second:boolean)=>[
      abc(Opcode.FASTCALL2,second&&variant==="different builtin"?BuiltinFunction.MATH_MAX:BuiltinFunction.MATH_MIN,4,5),
      second&&variant==="different auxiliary operand"?1:0,
      abc(Opcode.MOVE,6,4),abc(Opcode.MOVE,7,second&&variant==="different fallback"?1:0),
      ad(Opcode.GETIMPORT,5,2),0x80000400,abc(Opcode.CALL,5,3,second&&variant==="different result boundary"?3:2),
    ];
    const {module}=decode(proto({maxStackSize:8,numParams:1,constants:[...strings("math","min"),importConst(["math","min"])],instructions:[
      ad(Opcode.LOADN,1,0),ad(Opcode.LOADN,2,3),ad(Opcode.LOADN,3,1),ad(Opcode.LOADN,4,1),ad(Opcode.FORNPREP,2,19),
      ...packet(false),abc(Opcode.NOP,0),abc(Opcode.ADD,1,1,5),ad(Opcode.FORNLOOP,2,1),ad(Opcode.JUMP,0,8),
      ...packet(true),ad(variant==="poll"?Opcode.JUMPBACK:Opcode.JUMP,0,-11),abc(Opcode.LOADNIL,2),abc(Opcode.RETURN,1,3),
    ]}));
    const normalized=normalizeControlFlow(module).prototypes[module.mainProtoId]!;
    const live=buildControlFlowGraph(normalized).blocks.filter(b=>!b.unreachable).flatMap(b=>b.instructions);
    expect(live.filter(i=>i.opcode===Opcode.FASTCALL2)).toHaveLength(variant==="same"?1:2);
    expect(live.some(i=>i.opcode===Opcode.JUMPBACK)).toBe(variant==="poll");
  },
);
