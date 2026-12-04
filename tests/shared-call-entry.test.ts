import { nativeChildOutput } from "./native-child-output.ts";
import { expect, it } from "vitest";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { buildControlFlowGraph } from "../src/cfg/ControlFlowGraph.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";

it.each(["same", "different argument", "interruptible adapter", "open call"] as const)(
  "shares a peeled argument prefix only if it enters the identical fixed call (%s)", variant => {
    const input = proto({
      numParams: 3, maxStackSize: 8,
      instructions: [
        ad(Opcode.JUMPIF, 0, 3),       // 0 -> 4 or 1
        abc(Opcode.MOVE, 3, 1),        // 1, peeled alternate
        abc(Opcode.MOVE, 4, variant === "different argument" ? 0 : 2),
        ad(variant === "interruptible adapter" ? Opcode.JUMPBACK : Opcode.JUMP, 0, 2), // 3 -> 6
        abc(Opcode.MOVE, 3, 1),        // 4, loop entry
        abc(Opcode.MOVE, 4, 2),
        abc(Opcode.CALL, 3, 2, variant === "open call" ? 0 : 2), // 6, shared call
        ad(Opcode.JUMPIF, 3, 1),       // 7 -> 9 or 8
        ad(Opcode.JUMPBACK, 0, -5),   // 8 -> 4
        abc(Opcode.RETURN, 3, 2, 0),
      ],
    });
    const original=decode(input).module;
    const candidate = normalizeControlFlow(original).prototypes[0]!;
    const cfg = buildControlFlowGraph(candidate);
    const live = cfg.blocks.filter(b => !b.unreachable).flatMap(b => b.instructions);
    const prefix = live.filter(i => i.opcode === Opcode.MOVE && i.a === 3);
    if (variant !== "open call") {
      expect(prefix).toHaveLength(variant === "same" ? 1 : 2);
    } else {
      // The independent layout pass may share the identical operand moves,
      // but it must keep the open call and both ordered callback effects.
      expect(prefix.length === 1 || prefix.length === 2).toBe(true);
      expect(prefix.every(i => i.b === 1)).toBe(true);
      expect(live.find(i => i.opcode === Opcode.CALL)?.c).toBe(0);
      const stdout = nativeChildOutput(input, `
        for _,flag in {false,true} do
          local n = 0
          local result = run(flag,function(x)
            n += 1
            print(x,n)
            return n >= 2 and "ok",nil,99
          end,123)
          print(flag,n,result)
        end
      `);
      if (stdout !== undefined) expect(stdout).toBe(
        "123\t1\n123\t2\nfalse\t2\tok\n123\t1\n123\t2\ntrue\t2\tok\n");
    }
    expect(live.filter(i => i.opcode === Opcode.CALL)).toHaveLength(1);
    expect(live.filter(i => i.opcode === Opcode.JUMPBACK))
      .toHaveLength(variant === "interruptible adapter" ? 2 : 1);
  },
);
