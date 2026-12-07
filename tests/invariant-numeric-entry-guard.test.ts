import { nativeChildOutput } from "./native-child-output.ts";
import { expect, it } from "vitest";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";

it.each(["invariant", "written", "unknown"] as const)(
  "uses the first iteration entry only when the stepped guard is invariant (%s)", variant => {
    const input = proto({numParams:1,maxStackSize:8,instructions:[
      variant === "unknown" ? abc(Opcode.MOVE,1,0,0) : abc(Opcode.LOADB,1,1,0),
      ad(Opcode.LOADN,2,3),ad(Opcode.LOADN,3,1),ad(Opcode.LOADN,4,1),
      ad(Opcode.FORNPREP,2,7),       // 4 -> 12
      abc(Opcode.MOVE,5,4,0),        // first trip body
      variant === "written" ? abc(Opcode.NOT,1,1,0) : abc(Opcode.MOVE,6,5,0),
      ad(Opcode.FORNLOOP,2,1),       // 7 -> guard 9 or exit 8
      ad(Opcode.JUMP,0,3),
      ad(Opcode.JUMPIF,1,-5),        // 9 -> 5
      ad(Opcode.LOADN,5,99),
      ad(Opcode.JUMP,0,-5),         // 11 -> 7 (different work)
      abc(Opcode.RETURN,5,2,0),
    ]});
    const {module} = decode(input);
    const output = normalizeControlFlow(module).prototypes[module.mainProtoId]!;
    const cfg = buildControlFlowGraph(output);
    const prep = cfg.blocks.find(b => b.instructions.at(-1)?.opcode === Opcode.FORNPREP)!;
    const step = cfg.blocks.find(b => b.instructions.at(-1)?.opcode === Opcode.FORNLOOP)!;
    if (variant !== "unknown") {
      expect(step.branch === prep.fallthrough).toBe(variant === "invariant");
      if (variant === "written") {
        const stdout = nativeChildOutput(input, "print(run(true))");
        if (stdout !== undefined) expect(stdout).toBe("99\n");
      }
      return;
    }
    // A common dominating header does not prove the original guard true.
    expect(output.instructions.find(i => i.originalPc === 9)?.opcode).toBe(Opcode.JUMPIF);
    expect(output.instructions.find(i => i.originalPc === 10)?.d).toBe(99);
    const stdout = nativeChildOutput(input, "print(run(false), run(true))");
    if (stdout !== undefined) expect(stdout).toBe("99\t3\n");
  },
);
