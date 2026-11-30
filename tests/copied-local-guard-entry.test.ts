import { expect, it } from "vitest";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";

type Variant = "exact" | "different-comparison" | "extra-entrance";

function fixture(mode: Variant) {
  const ops: Array<number | {opcode: Opcode; register: number; next: string}> = [];
  const labels = new Map<string, number>();
  const label = (name: string) => labels.set(name, ops.length);
  const jump = (opcode: Opcode, register: number, next: string, aux?: number) => {
    ops.push({opcode, register, next});
    if (aux !== undefined) ops.push(aux);
  };
  ops.push(ad(Opcode.LOADN, 5, 0));
  if (mode === "extra-entrance") jump(Opcode.JUMPIF, 1, "move");
  ops.push(abc(Opcode.LOADB, 3, 0, 0));
  jump(Opcode.JUMPIFNOTLT, 5, "truthy", 0);
  label("move");
  ops.push(abc(Opcode.MOVE, 3, 5, 0));
  label("truthy");
  jump(Opcode.JUMPIF, 3, "body");
  jump(Opcode.JUMP, 0, "exit");
  label("body");
  ops.push(ad(Opcode.LOADN, 4, 1), abc(Opcode.ADD, 5, 3, 4), abc(Opcode.LOADB, 3, 0, 0));
  jump(Opcode.JUMPIFNOTLT, 5, "truthy", mode === "different-comparison" ? 2 : 0);
  jump(Opcode.JUMP, 0, "move");
  label("exit");
  ops.push(abc(Opcode.RETURN, 5, 2, 0));
  const instructions = ops.map((op, index) => typeof op === "number" ? op :
    ad(op.opcode, op.register, labels.get(op.next)! - index - 1));
  return proto({maxStackSize: 6, numParams: 3, instructions});
}

it.each([["exact", 1], ["different-comparison", 2], ["extra-entrance", 2]] as const)(
  "canonicalizes only an equivalent local guard with exclusive SCC entrances (%s)", (mode, expected) => {
    const module = decode(fixture(mode)).module;
    const count = (m: typeof module) => m.prototypes[m.mainProtoId]!.instructions
      .filter(insn => insn.opcode === Opcode.JUMPIFNOTLT).length;
    expect(count(module)).toBe(2);
    expect(count(normalizeControlFlow(module))).toBe(expected);
  },
);
