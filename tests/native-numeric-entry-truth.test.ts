import { expect, it } from "vitest";
import { hasRepeatedNumericLookupTruth, normalizeControlFlow } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto, strings } from "./helpers.ts";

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

it.each([Opcode.JUMPIF, Opcode.JUMPIFNOT])("folds numeric truth when a shared target alone supplies no packet proof (%s)", op => {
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
    expect(normalized.instructions.some(i=>(i.originalPc??i.pc)===4&&i.opcode===op)).toBe(false);
    expect(normalized.instructions.some(i=>i.opcode===Opcode.FORNPREP)).toBe(true);
  }
});

it.each(["same lookup","different field","different guard","different latch","poll before lookup"] as const)(
  "requires matching effectful lookup and the native repeated truth test (%s)", variant=>{
    const {module} = decode(proto({numParams:2,maxStackSize:8,constants:strings("take","other"),instructions:[
      ad(Opcode.LOADN,4,3),ad(Opcode.LOADN,5,1),abc(Opcode.MOVE,6,1),
      ad(Opcode.FORNPREP,4,17),        // 3 -> 21 after zero trips
      ad(Opcode.JUMPIFNOT,6,7),       // 4 -> lookup at 12
      variant==="poll before lookup" ? ad(Opcode.JUMPBACK,0,0) : abc(Opcode.NOP,0),
      abc(Opcode.GETTABLE,7,0,6),abc(Opcode.GETTABLEKS,7,7),0,
      ad(Opcode.JUMPIFNOT,7,9),       // 9 -> shared latch at 19
      abc(Opcode.MOVE,3,6),ad(Opcode.JUMP,0,10),
      abc(Opcode.GETTABLE,7,0,6),abc(Opcode.GETTABLEKS,7,7),variant==="different field"?1:0,
      ad(Opcode.JUMPIFNOT,variant==="different guard"?7:6,-7),
      ad(Opcode.JUMPIFNOT,7,2),       // 16 -> shared latch
      abc(Opcode.MOVE,3,6),ad(Opcode.JUMP,0,3),
      ad(Opcode.FORNLOOP,4,variant==="different latch"?-14:-8),
      ad(Opcode.JUMP,0,0),abc(Opcode.LOADNIL,3),abc(Opcode.RETURN,3,2),
    ]}));
    const ops=module.prototypes[0]!.instructions;
    const pcs=new Map(ops.map((i,n)=>[i.pc,n]));
    expect(hasRepeatedNumericLookupTruth(ops,pcs,4,4,ops[4]!)).toBe(variant==="same lookup");
  },
);
