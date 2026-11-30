import {readFileSync} from "node:fs";
import {expect,it} from "vitest";
import {decodeBytecode} from "../src/decode/Decoder.ts";
import {layoutControlFlow} from "../src/decode/ControlFlowLayout.ts";
import {Opcode} from "../src/decode/Opcode.ts";

it.each(["ordinary-layout-bridge","genuine-interrupt-bridge"] as const)(
  "does not mistake a synthetic short fallthrough for an original interrupt (%s)",name=>{
    const bytes=readFileSync(new URL(`./fixtures/ordinary-layout-bridge/${name}.luauc`,import.meta.url));
    const {module}=decodeBytecode(bytes,{opcodeEncoding:"official"});
    const original=module.prototypes[module.mainProtoId]!;
    const laid=layoutControlFlow(original);
    expect(laid).not.toBe(original);
    const bridges=laid.instructions.filter(i=>i.originalPc===undefined && i.jumpTarget!==undefined);
    expect(bridges.every(i=>i.opcode===Opcode.JUMP)).toBe(true);
    if (name==="ordinary-layout-bridge") expect(bridges.length).toBeGreaterThan(0);
    const decoded=original.instructions.filter(i=>i.opcode===Opcode.JUMPX).map(i=>i.pc);
    expect(laid.instructions.filter(i=>i.opcode===Opcode.JUMPX).map(i=>i.originalPc)).toEqual(decoded);
  },
);
