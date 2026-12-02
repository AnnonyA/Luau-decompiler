import {expect,it} from "vitest";
import {linkNumericStepEntries} from "../src/decode/NormalizeControlFlow.ts";
import {abc,ad,CaptureType,decode,Opcode,proto} from "./helpers.ts";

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

it.each(["same", "false guard", "observed bound", "different reset"] as const)(
  "handles the redundant literal test on subsequent entries too (%s)", variant => {
    const { module } = decode(proto({
      maxStackSize: 6, constants: [{kind: "number", value: 1}],
      instructions: [
        ad(Opcode.LOADN, 0, 0), ad(Opcode.LOADN, 1, 3), ad(Opcode.LOADN, 2, 1),
        ad(Opcode.LOADN, 3, 1), ad(Opcode.FORNPREP, 1, 15),
        ad(Opcode.LOADN, 4, 0), ad(Opcode.JUMP, 0, 2),
        abc(Opcode.NOP, 0), abc(Opcode.NOP, 0),
        variant === "observed bound" ? abc(Opcode.MOVE, 0, 5) : ad(Opcode.LOADN, 5, 42),
        abc(Opcode.ADDK, 0, 0, 0), ad(Opcode.FORNLOOP, 1, 1), ad(Opcode.JUMP, 0, 7),
        ad(Opcode.LOADN, 4, variant === "different reset" ? 1 : 0),
        ad(Opcode.LOADN, 5, variant === "false guard" ? 0 : 1),
        ad(Opcode.JUMPIFNOTLT, 4, -5), 5, ad(Opcode.JUMP, 0, -9),
        abc(Opcode.NOP, 0), abc(Opcode.NOP, 0), abc(Opcode.RETURN, 0, 2),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!;
    const linked = linkNumericStepEntries(p, module.prototypes);
    expect(linked.instructions.find(i => i.opcode === Opcode.FORNLOOP)?.jumpTarget)
      .toBe(variant === "same" ? 5 : 13);
    expect(linked === p).toBe(variant !== "same");
  },
);

it.each(["same", "different literal", "wrong register", "poll"] as const)(
  "shares the actual index initialization of a nested numeric iterator (%s)", variant => {
    const index = variant === "wrong register" ? 7 : 6;
    const { module } = decode(proto({
      numParams: 1, instructions: [
        ad(Opcode.LOADN, 1, 3), ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 3, 1),
        ad(Opcode.FORNPREP, 1, 11), ad(Opcode.LOADN, index, 1),
        ad(Opcode.LOADN, 4, 3), ad(Opcode.LOADN, 5, 1), ad(Opcode.FORNPREP, 4, 2),
        abc(Opcode.MOVE, 0, 6), ad(Opcode.FORNLOOP, 4, -2), ad(Opcode.FORNLOOP, 1, 1),
        ad(Opcode.JUMP, 0, 3), ad(Opcode.LOADN, index, variant === "different literal" ? 2 : 1),
        ad(variant === "poll" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -9),
        abc(Opcode.RETURN, 0, 1), abc(Opcode.RETURN, 0, 2),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!, linked = linkNumericStepEntries(p, module.prototypes);
    expect(linked.instructions.find(i => i.pc === 10)?.jumpTarget).toBe(variant === "same" ? 4 : 12);
    expect(linked === p).toBe(variant !== "same");
  },
);

it.each(["same bound", "different bound", "test can exit", "poll"] as const)(
  "rejoins a numeric guard when both openings already write its live bound (%s)", variant => {
    const bound = variant === "test can exit" ? 0 : 1;
    const {module} = decode(proto({maxStackSize: 6, instructions: [
      ad(Opcode.LOADN, 0, 0), ad(Opcode.LOADN, 1, 2), ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 3, 1),
      ad(Opcode.FORNPREP, 1, 13), ad(Opcode.LOADN, 4, 0), ad(Opcode.LOADN, 5, bound),
      ad(Opcode.JUMPIFNOTLT, 4, 5), 5, abc(Opcode.MOVE, 0, 5), ad(Opcode.LOADN, 5, 42),
      ad(Opcode.JUMP, 0, 1), abc(Opcode.RETURN, 0, 1), ad(Opcode.FORNLOOP, 1, 1),
      ad(Opcode.JUMP, 0, 3), ad(Opcode.LOADN, 4, 0),
      ad(Opcode.LOADN, 5, variant === "different bound" ? 2 : bound),
      ad(variant === "poll" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -9), abc(Opcode.RETURN, 0, 2),
    ]}));
    const p = module.prototypes[module.mainProtoId]!, result = linkNumericStepEntries(p, module.prototypes);
    expect(result.instructions.find(i => i.pc === 13)?.jumpTarget).toBe(variant === "same bound" ? 5 : 15);
    expect(result === p).toBe(variant !== "same bound");
  },
);

it.each(["same capture", "different capture", "different bound"] as const)(
  "matches a fresh iteration closure before the same proved literal guard (%s)", variant => {
    const packet = (repeated: boolean) => [
      ad(Opcode.NEWCLOSURE, 6, 0),
      abc(Opcode.CAPTURE, CaptureType.VAL, repeated && variant === "different capture" ? 2 : 3),
      ad(Opcode.LOADN, 4, 0), ad(Opcode.LOADN, 5, repeated && variant === "different bound" ? 2 : 1),
    ];
    const {module} = decode(proto({
      children: [proto({numUpvalues: 1, instructions: [abc(Opcode.RETURN, 0, 1)]})],
      instructions: [
        ad(Opcode.LOADN, 0, 0), ad(Opcode.LOADN, 1, 2), ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 3, 1),
        ad(Opcode.FORNPREP, 1, 17), ...packet(false),
        ad(Opcode.JUMPIFNOTLT, 4, 5), 5, abc(Opcode.MOVE, 0, 5), ad(Opcode.LOADN, 5, 42),
        ad(Opcode.JUMP, 0, 1), abc(Opcode.RETURN, 0, 1), ad(Opcode.FORNLOOP, 1, 1),
        ad(Opcode.JUMP, 0, 5), ...packet(true), ad(Opcode.JUMP, 0, -11), abc(Opcode.RETURN, 0, 2),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!, result = linkNumericStepEntries(p, module.prototypes);
    expect(result.instructions.find(i => i.pc === 15)?.jumpTarget).toBe(variant === "same capture" ? 5 : 17);
    expect(result === p).toBe(variant !== "same capture");
  },
);

it.each(["shared bound", "guard can exit", "different incoming bound"] as const)(
  "recognizes the exact destination even when it starts at the repeated bound (%s)", variant => {
    const bound = variant === "guard can exit" ? 0 : 1;
    const {module} = decode(proto({maxStackSize: 6, instructions: [
      ad(Opcode.LOADN, 0, 0), ad(Opcode.LOADN, 1, 2), ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 3, 1),
      ad(Opcode.FORNPREP, 1, 14), ad(Opcode.LOADN, 4, 0), ad(Opcode.LOADN, 5, bound),
      ad(Opcode.JUMPIFNOTLT, 4, 5), 5,
      ad(Opcode.JUMP, 0, 7), // selected guard edge goes to the existing bound load
      abc(Opcode.MOVE, 0, 5), ad(Opcode.LOADN, 5, 42), ad(Opcode.JUMP, 0, 1),
      abc(Opcode.RETURN, 0, 1), ad(Opcode.FORNLOOP, 1, 1),
      ad(Opcode.JUMP, 0, 3), ad(Opcode.LOADN, 4, 0),
      ad(Opcode.LOADN, 5, variant === "different incoming bound" ? 2 : bound),
      ad(Opcode.JUMP, 0, -9), abc(Opcode.RETURN, 0, 2),
    ]}));
    const p = module.prototypes[module.mainProtoId]!, result = linkNumericStepEntries(p, module.prototypes);
    expect(result.instructions.find(i => i.pc === 14)?.jumpTarget).toBe(variant === "shared bound" ? 5 : 16);
    expect(result === p).toBe(variant !== "shared bound");
  },
);
