import {readFileSync} from "node:fs";
import {expect,it} from "vitest";
import {decodeBytecode} from "../src/decode/Decoder.ts";
import {decodeCodeStream} from "../src/decode/DecodedInstruction.ts";
import {normalizeControlFlow} from "../src/decode/NormalizeControlFlow.ts";
import {encodeAd,Opcode} from "../src/decode/Opcode.ts";

it.each(["same","different divisor","different edge"] as const)(
  "unifies parity setup without discarding a real interrupt or distinct operand (%s)",variant=>{
    const bytes=readFileSync(new URL("./fixtures/repeat-parity-entry/repeat-parity-entry.luauc",import.meta.url));
    const {module}=decodeBytecode(bytes,{opcodeEncoding:"official"});
    const worker=module.prototypes[module.prototypes[module.mainProtoId]!.childProtoIds[0]!]!;
    const code=worker.code.slice();
    if(variant==="different divisor"){
      const div=worker.instructions.filter(i=>i.opcode===Opcode.LOADK && i.a===4 && i.d===1).at(-1)!;
      code[div.pc]=encodeAd(Opcode.LOADK,4,0);
    }
    if(variant==="different edge"){
      const back=worker.instructions.find(i=>i.opcode===Opcode.JUMPBACK)!;
      code[back.pc]=encodeAd(Opcode.JUMP,0,back.d);
    }
    module.prototypes[worker.id]={...worker,code,instructions:decodeCodeStream(code,worker.constants.length)};
    const out=normalizeControlFlow(module).prototypes[worker.id]!.instructions;
    expect(out.filter(i=>i.opcode===Opcode.ADD)).toHaveLength(variant==="same"?1:2);
    expect(out.filter(i=>i.opcode===Opcode.JUMPBACK)).toHaveLength(variant==="different edge"?0:1);
  },
);
