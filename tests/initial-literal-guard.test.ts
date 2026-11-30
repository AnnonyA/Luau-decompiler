import {expect,it} from "vitest";
import {linkNumericStepEntries} from "../src/decode/NormalizeControlFlow.ts";
import {abc,ad,decode,Opcode,proto} from "./helpers.ts";

it.each(["same","false guard","different init","live scratch","different target"] as const)(
  "redirects a numeric step only for a proved identical opening (%s)", variant => {
    const {module} = decode(proto({maxStackSize:6,constants:[{kind:"number",value:1}],instructions:[
      ad(Opcode.LOADN,0,0),ad(Opcode.LOADN,1,3),ad(Opcode.LOADN,2,1),ad(Opcode.LOADN,3,1),
      ad(Opcode.FORNPREP,1,12),ad(Opcode.LOADN,4,0),ad(Opcode.LOADN,5,variant==="false guard"?0:1),
      ad(Opcode.JUMPIFNOTLT,4,variant==="different target"?9:5),5,
      abc(Opcode.ADDK,4,4,0),variant==="live scratch"?abc(Opcode.MOVE,0,5):ad(Opcode.LOADN,5,42),
      abc(Opcode.ADDK,0,0,0),ad(Opcode.JUMPBACK,0,-7),ad(Opcode.FORNLOOP,1,1),ad(Opcode.JUMP,0,2),
      ad(Opcode.LOADN,4,variant==="different init"?1:0),ad(Opcode.JUMP,0,-8),abc(Opcode.RETURN,0,2),
    ]}));
    const result = linkNumericStepEntries(module.prototypes[module.mainProtoId]!, module.prototypes);
    expect(result.instructions.find(i=>i.opcode===Opcode.FORNLOOP)?.jumpTarget).toBe(variant==="same"?5:15);
    expect(result.instructions.find(i=>i.opcode===Opcode.JUMPBACK)?.jumpTarget).toBe(6);
  },
);
