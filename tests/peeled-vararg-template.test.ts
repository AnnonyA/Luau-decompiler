import {readFileSync} from "node:fs";
import {expect,it} from "vitest";
import {decodeBytecode} from "../src/decode/Decoder.ts";
import {linkNumericStepEntries} from "../src/decode/NormalizeControlFlow.ts";
import {Opcode} from "../src/decode/Opcode.ts";

it.each([["fresh-vararg-template",true],["cached-vararg-template",true],["different-vararg-template",false]] as const)(
  "preserves the closure template and ordered first packet (%s)", (name,shared)=>{
    const bytes=readFileSync(new URL(`./fixtures/peeled-vararg-template/${name}.luauc`,import.meta.url));
    const {module}=decodeBytecode(bytes,{opcodeEncoding:"official"});
    const p=module.prototypes.find(proto=>proto.instructions.some(i=>i.opcode===Opcode.FORNLOOP))!;
    const linked=linkNumericStepEntries(p,module.prototypes);
    const prep=p.instructions.findIndex(i=>i.opcode===Opcode.FORNPREP);
    const step=p.instructions.find(i=>i.opcode===Opcode.FORNLOOP)!;
    expect(linked.instructions.find(i=>i.pc===step.pc)?.jumpTarget).toBe(shared?p.instructions[prep+1]?.pc:step.jumpTarget);
    expect(linked===p).toBe(!shared);
  },
);
