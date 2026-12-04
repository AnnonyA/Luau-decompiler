import {expect,it} from "vitest";
import {linkNumericStepEntries,normalizeControlFlow} from "../src/decode/NormalizeControlFlow.ts";
import {buildControlFlowGraph} from "../src/cfg/ControlFlowGraph.ts";
import {abc,ad,decode,Opcode,proto,strings} from "./helpers.ts";

it.each(["same","different string","opposite sense","swapped arms","poll"] as const)(
  "keeps the exact string constant and ordered destinations in peeled comparisons (%s)",variant=>{
    const {module}=decode(proto({numParams:1,maxStackSize:7,constants:[
      ...strings("#","G"),{kind:"number",value:1},{kind:"number",value:10},
    ],instructions:[
      ad(Opcode.LOADN,6,0),ad(Opcode.LOADN,1,3),ad(Opcode.LOADN,2,1),ad(Opcode.LOADN,3,1),
      ad(Opcode.FORNPREP,1,13),                  // 4 -> 18 on exhaustion
      abc(Opcode.GETTABLE,4,0,3),                // 5: first copy
      ad(Opcode.JUMPXEQKS,4,2),0,                // 6: taken 9, fallthrough 8
      ad(Opcode.JUMP,0,2),                       // 8 -> 11
      abc(Opcode.ADDK,6,6,2),ad(Opcode.JUMP,0,1),// 9 -> 12
      abc(Opcode.ADDK,6,6,3),                    // 11 -> 12
      ad(Opcode.FORNLOOP,1,1),ad(Opcode.JUMP,0,4), // 12 -> 14; 13 -> 18
      abc(Opcode.GETTABLE,4,0,3),                // 14: repeated copy
      ad(Opcode.JUMPXEQKS,4,variant==="swapped arms"?-5:-7),
      variant==="different string"?1:variant==="opposite sense"?0x80000000:0,
      ad(variant==="poll"?Opcode.JUMPBACK:Opcode.JUMP,0,variant==="swapped arms"?-9:-7),
      abc(Opcode.RETURN,6,2),
    ]}));
    const before=module.prototypes[module.mainProtoId]!;
    const linked=linkNumericStepEntries(before,module.prototypes);
    expect(linked.instructions.find(i=>i.pc===12)?.jumpTarget).toBe(variant==="same"?5:14);
    const cfg=buildControlFlowGraph(normalizeControlFlow(module).prototypes[module.mainProtoId]!);
    const live=cfg.blocks.filter(b=>!b.unreachable).flatMap(b=>b.instructions);
    expect(live.filter(i=>i.opcode===Opcode.GETTABLE)).toHaveLength(variant==="same"?1:2);
    expect(live.some(i=>i.opcode===Opcode.JUMPBACK)).toBe(variant==="poll");
  });
