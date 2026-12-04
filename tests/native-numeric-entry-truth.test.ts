import { expect, it } from "vitest";
import { normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto } from "./helpers.ts";

it.each([Opcode.JUMPIF, Opcode.JUMPIFNOT])("folds a direct numeric-entry truth test (%s) only on a proven route", op => {
  for (const variant of ["direct", "bypass", "different operand"] as const) {
    const {module} = decode(proto({numParams: 3, maxStackSize: 8, instructions: [
      ad(Opcode.LOADN, 4, 2),                  // limit
      ad(Opcode.LOADN, 5, 1),                  // step
      abc(Opcode.MOVE, 6, 1),                  // index: native prep converts this
      variant === "bypass" ? ad(Opcode.JUMPIF, 0, 1) : abc(Opcode.NOP, 0),
      ad(Opcode.FORNPREP, 4, 5),               // skip to 10 on zero trips
      ad(op, variant === "different operand" ? 2 : 6, 2),
      ad(Opcode.LOADN, 7, 18),
      abc(Opcode.RETURN, 7, 2),
      ad(Opcode.LOADN, 7, 39),
      abc(Opcode.RETURN, 7, 2),
      ad(Opcode.LOADN, 7, 52),
      abc(Opcode.RETURN, 7, 2),
    ]}));
    const normalized = normalizeControlFlow(module).prototypes[0]!;
    expect(normalized.instructions.some(i => (i.originalPc ?? i.pc) === 5 && i.opcode === op))
      .toBe(variant !== "direct");
    expect(normalized.instructions.some(i => i.opcode === Opcode.FORNPREP)).toBe(true);
    expect(normalized.instructions.some(i => i.opcode === Opcode.LOADN && i.d === 52)).toBe(true);
  }
});

it.each([Opcode.JUMPIF, Opcode.JUMPIFNOT])("keeps a first-trip edge shared with a physical numeric lap (%s)", op => {
  for (const sameTarget of [true, false]) {
    const {module} = decode(proto({numParams: 1, maxStackSize: 8, instructions: [
      ad(Opcode.LOADN, 4, 2),                  // limit
      ad(Opcode.LOADN, 5, 1),                  // step
      abc(Opcode.MOVE, 6, 0),                  // native prep checks this index
      ad(Opcode.FORNPREP, 4, 6),               // zero-trip exit at pc 10
      ad(op, 6, 2),                            // first-trip branch to pc 7
      ad(Opcode.JUMP, 0, 0),                  // reach the physical repeated lap
      ad(Opcode.FORNLOOP, 4, sameTarget ? 0 : 2),
      ad(Opcode.LOADN, 7, 18),
      abc(Opcode.RETURN, 7, 2),
      abc(Opcode.RETURN, 0, 1),
      ad(Opcode.LOADN, 7, 52),
      abc(Opcode.RETURN, 7, 2),
    ]}));
    const normalized=normalizeControlFlow(module).prototypes[0]!;
    expect(normalized.instructions.some(i=>(i.originalPc??i.pc)===4&&i.opcode===op)).toBe(sameTarget);
    expect(normalized.instructions.some(i=>i.opcode===Opcode.FORNPREP)).toBe(true);
  }
});

it.each(["allocation","modulo","external value","overwritten allocation"] as const)(
  "uses live local truth facts without deleting table allocation or uncertain tests (%s)", variant=>{
  const {module}=decode(proto({numParams:1,maxStackSize:8,instructions:[
    ad(Opcode.LOADN,4,2),                     // limit
    ad(Opcode.LOADN,5,1),                     // step
    ad(Opcode.LOADN,6,1),                     // index
    ad(Opcode.FORNPREP,4,8),                  // zero-trip exit at 12
    abc(Opcode.NEWTABLE,1,0,0),0,
    variant==="overwritten allocation" ? abc(Opcode.MOVE,1,0,0) : abc(Opcode.MOD,2,6,5),
    ad(Opcode.JUMPIFNOT,variant==="modulo"?2:variant==="external value"?0:1,3),
    ad(Opcode.LOADN,3,18),
    ad(Opcode.FORNLOOP,4,-6),                 // back to allocation at 4
    abc(Opcode.RETURN,3,2,0),
    abc(Opcode.RETURN,0,2,0),
    abc(Opcode.RETURN,0,1,0),
  ]}));
  const p=normalizeControlFlow(module).prototypes[0]!;
  expect(p.instructions.some(i=>(i.originalPc??i.pc)===7&&i.opcode===Opcode.JUMPIFNOT))
    .toBe(variant==="external value"||variant==="overwritten allocation");
  expect(p.instructions.some(i=>i.opcode===Opcode.NEWTABLE)).toBe(true);
});
