import {readFileSync} from "node:fs";
import {expect,it} from "vitest";
import {decodeBytecode} from "../src/decode/Decoder.ts";
import {restoreLiteralFirstWhileTest} from "../src/decode/NormalizeControlFlow.ts";
import {Opcode} from "../src/decode/Opcode.ts";

it.each([["literal-first-while",true],["literal-while-must-bypass",false]] as const)(
  "only restores a first test with the guaranteed same destination (%s)",(name,shared)=>{
    const bytes=readFileSync(new URL(`./fixtures/literal-first-while/${name}.luauc`,import.meta.url));
    const {module}=decodeBytecode(bytes,{opcodeEncoding:"official"});
    const p=module.prototypes[module.mainProtoId]!;
    const rewritten=restoreLiteralFirstWhileTest(p);
    const test=p.instructions.find(i=>i.opcode===Opcode.JUMPXEQKN)!;
    const initial=p.instructions.find(i=>i.opcode===Opcode.JUMP)!;
    expect(rewritten.instructions.find(i=>i.pc===initial.pc)?.jumpTarget).toBe(shared?test.pc:initial.jumpTarget);
    expect(rewritten.instructions.filter(i=>i.opcode===Opcode.JUMPBACK).map(i=>i.rawWord)).toEqual(
      p.instructions.filter(i=>i.opcode===Opcode.JUMPBACK).map(i=>i.rawWord));
  },
);

it.each([["literal-scratch-while", true], ["literal-scratch-observed", false], ["literal-scratch-open", true]] as const)(
  "restores a register comparison only if its scratch slot is unobserved (%s)", (name, shared) => {
    const bytes = readFileSync(new URL(`./fixtures/literal-first-while/${name}.luauc`, import.meta.url));
    const {module} = decodeBytecode(bytes, {opcodeEncoding: "official"});
    const prototype = module.prototypes[module.mainProtoId]!;
    const initial = prototype.instructions.find(i => i.opcode === Opcode.JUMP)!;
    const test = prototype.instructions.find(i => i.opcode === Opcode.JUMPIFEQ)!;
    const rewritten = restoreLiteralFirstWhileTest(prototype);
    expect(rewritten.instructions.find(i => i.pc === initial.pc)?.jumpTarget)
      .toBe(shared ? test.pc - 1 : initial.jumpTarget);
    expect(rewritten.instructions.filter(i => i.opcode === Opcode.JUMPBACK).map(i => i.rawWord))
      .toEqual(prototype.instructions.filter(i => i.opcode === Opcode.JUMPBACK).map(i => i.rawWord));
  },
);
