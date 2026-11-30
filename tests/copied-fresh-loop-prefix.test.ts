import {expect, it} from "vitest";
import {buildControlFlowGraph} from "../src/cfg/ControlFlowGraph.ts";
import {normalizeControlFlow} from "../src/decode/NormalizeControlFlow.ts";
import {abc, ad, CaptureType, decode, Opcode, proto} from "./helpers.ts";

it.each(["same", "different capture order", "different value source", "different continuation", "poll"] as const)(
  "shares exactly identical fresh closures before a physical loop continuation (%s)", variant => {
    const packet = (second: boolean) => {
      const captures = [abc(Opcode.CAPTURE, CaptureType.REF, 0),
        abc(Opcode.CAPTURE, CaptureType.VAL, second && variant === "different value source" ? 3 : 4)];
      if (second && variant === "different capture order") captures.reverse();
      return [ad(Opcode.NEWCLOSURE, 5, 0), ...captures];
    };
    const reader = proto({maxStackSize:3,numUpvalues:2,instructions:[
      abc(Opcode.GETUPVAL,0,0),abc(Opcode.GETUPVAL,1,1),abc(Opcode.LOADNIL,2),abc(Opcode.RETURN,0,4),
    ]});
    const {module}=decode(proto({maxStackSize:6,numParams:1,children:[reader],
      constants:[{kind:"number",value:1}],instructions:[
        abc(Opcode.NEWTABLE,1),0,ad(Opcode.LOADN,2,2),ad(Opcode.LOADN,3,1),ad(Opcode.LOADN,4,1),ad(Opcode.FORNPREP,2,11),
        ...packet(false),abc(Opcode.ADDK,0,0,0),abc(Opcode.SETTABLE,5,1,4),ad(Opcode.FORNLOOP,2,1),ad(Opcode.JUMP,0,4),
        ...packet(true),ad(variant==="poll"?Opcode.JUMPBACK:Opcode.JUMP,0,variant==="different continuation"?-7:-8),
        abc(Opcode.CLOSEUPVALS,0),abc(Opcode.RETURN,1,2),
      ],
    }));
    const normalized=normalizeControlFlow(module).prototypes[module.mainProtoId]!;
    const live=buildControlFlowGraph(normalized).blocks.filter(b=>!b.unreachable).flatMap(b=>b.instructions);
    expect(live.filter(i=>i.opcode===Opcode.NEWCLOSURE)).toHaveLength(variant==="same"?1:2);
    expect(live.some(i=>i.opcode===Opcode.JUMPBACK)).toBe(variant==="poll");
  },
);
