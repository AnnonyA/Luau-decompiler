import {expect, it} from "vitest";
import {buildControlFlowGraph} from "../src/cfg/ControlFlowGraph.ts";
import {normalizeControlFlow} from "../src/decode/NormalizeControlFlow.ts";
import {abc, ad, decode, Opcode, proto, strings} from "./helpers.ts";

it.each(["same", "different callee", "different first argument", "fixed pack", "poll"] as const)(
 "shares only the exact looked-up callee and open argument packet (%s)", variant=>{
  const packet=(right:boolean)=>[
    abc(Opcode.GETGLOBAL,2),right&&variant==="different callee"?2:0,
    ad(Opcode.LOADK,3,right&&variant==="different first argument"?3:1),
    abc(Opcode.GETVARARGS,4,right&&variant==="fixed pack"?2:0),
  ];
  const {module}=decode(proto({maxStackSize:8,numParams:1,isVararg:true,constants:strings("print","args","warn","other"),instructions:[
    abc(Opcode.PREPVARARGS,1),ad(Opcode.JUMPIFNOT,0,6),ad(Opcode.LOADN,1,17),...packet(false),
    ad(variant==="poll"?Opcode.JUMPBACK:Opcode.JUMP,0,5),ad(Opcode.LOADN,1,23),...packet(true),
    abc(Opcode.CALL,2,0,1),abc(Opcode.LOADNIL,2),abc(Opcode.RETURN,1,3),
  ]}));
  const normalized=normalizeControlFlow(module).prototypes[module.mainProtoId]!;
  const live=buildControlFlowGraph(normalized).blocks.filter(b=>!b.unreachable).flatMap(b=>b.instructions);
  expect(live.filter(i=>i.opcode===Opcode.GETVARARGS)).toHaveLength(variant==="same"?1:2);
  expect(live.some(i=>i.opcode===Opcode.JUMPBACK)).toBe(variant==="poll");
 });
