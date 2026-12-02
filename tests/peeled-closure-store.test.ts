import {readFileSync} from "node:fs";
import {expect,it} from "vitest";
import {decodeBytecode} from "../src/decode/Decoder.ts";
import {linkNumericStepEntries} from "../src/decode/NormalizeControlFlow.ts";
import {Opcode} from "../src/decode/Opcode.ts";
import {abc, ad, CaptureType, decode, proto, ret} from "./helpers.ts";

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

it.each(["same", "different close", "different capture", "interrupt"] as const)(
  "keeps duplicated REF stores only when their closes and step agree (%s)", variant => {
    const packet = (second: boolean) => [
      ad(Opcode.LOADK, 7, 0), abc(Opcode.MUL, 5, 4, 7), ad(Opcode.NEWCLOSURE, 6, 0),
      abc(Opcode.CAPTURE, CaptureType.REF, 0), abc(Opcode.CAPTURE, CaptureType.REF,
        second && variant === "different capture" ? 7 : 5),
      abc(Opcode.SETTABLE, 6, 1, 4), ad(Opcode.LOADK, 7, 1), abc(Opcode.SUB, 0, 0, 7),
      abc(Opcode.CLOSEUPVALS, second && variant === "different close" ? 6 : 5),
    ];
    const { module } = decode(proto({
      numParams: 2,
      children: [proto({numUpvalues: 2, instructions: [ret()]})],
      constants: [{kind: "number", value: 0.5}, {kind: "number", value: 3}],
      instructions: [
        ad(Opcode.LOADN, 0, 0), ad(Opcode.LOADN, 2, 4),
        ad(Opcode.LOADN, 3, 1), ad(Opcode.LOADN, 4, 1), ad(Opcode.FORNPREP, 2, 21),
        ...packet(false), ad(Opcode.FORNLOOP, 2, 1), ad(Opcode.JUMP, 0, 10),
        ...packet(true), ad(variant === "interrupt" ? Opcode.JUMPBACK : Opcode.JUMP, 0, -12),
        abc(Opcode.CLOSEUPVALS, 0), ret(),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!;
    const result = linkNumericStepEntries(p, module.prototypes);
    const step = result.instructions.find(i => i.opcode === Opcode.FORNLOOP);
    expect(step?.jumpTarget).toBe(variant === "same" ? 5 : 16);
    expect(result === p).toBe(variant !== "same");
  },
);
