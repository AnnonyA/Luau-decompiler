import {readFileSync} from "node:fs";
import {expect,it} from "vitest";
import {decodeBytecode} from "../src/decode/Decoder.ts";
import {linkNumericStepEntries} from "../src/decode/NormalizeControlFlow.ts";
import {Opcode} from "../src/decode/Opcode.ts";

it.each([["peeled-closure-store",true],["different-closure-store",false]] as const)(
  "requires identical captures and stores in peeled closure packets (%s)",(name,shared)=>{
    const bytes=readFileSync(new URL(`./fixtures/peeled-closure-store/${name}.luauc`,import.meta.url));
    const {module}=decodeBytecode(bytes,{opcodeEncoding:"official"});
    const original=module.prototypes.find(p=>p.instructions.some(i=>i.opcode===Opcode.FORNLOOP))!;
    const linked=linkNumericStepEntries(original,module.prototypes);
    const prep=original.instructions.findIndex(i=>i.opcode===Opcode.FORNPREP);
    const step=original.instructions.find(i=>i.opcode===Opcode.FORNLOOP)!;
    const target=linked.instructions.find(i=>i.pc===step.pc)?.jumpTarget;
    expect(target).toBe(shared?original.instructions[prep+1]?.pc:step.jumpTarget);
    expect(linked===original).toBe(!shared);
  },
);
