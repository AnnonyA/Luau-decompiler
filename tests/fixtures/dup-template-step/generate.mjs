import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {encodeE, Opcode} from "../../../dist/decode/Opcode.js";

const a = (op, A, B = 0, C = 0) => abc(Opcode[op], A, B, C);
const j = (op, A, D) => ad(Opcode[op], A, D);
const thunk = {maxStackSize: 1, numParams: 0, numUpvalues: 0,
  instructions: [a("RETURN", 0, 1)]};
const build = {maxStackSize: 6, numParams: 1, numUpvalues: 0, children: [thunk],
  constants: [{kind:"closure", protoId:0}], instructions: [
    a("MOVE", 1, 0), j("LOADN", 2, 1), j("LOADN", 3, 1), a("LOADNIL", 4),
    j("FORNPREP", 1, 5), j("DUPCLOSURE", 4, 0), j("FORNLOOP", 1, 1), encodeE(Opcode.JUMPX, 2),
    j("DUPCLOSURE", 4, 0), j("JUMP", 0, -4), j("LOADN", 4, 17), a("LOADNIL", 5), a("RETURN", 4, 3),
  ]};
const root = {maxStackSize: 4, numParams: 0, numUpvalues: 0, isVararg: true, children: [build],
  constants: [{kind:"string", value:"print"}], instructions: [
    a("PREPVARARGS", 0), j("NEWCLOSURE", 0, 0),
    ...[1, 3, 0].flatMap(n => [
      a("MOVE", 2, 0), j("LOADN", 3, n), a("CALL", 2, 2, 3),
      a("GETGLOBAL", 1), 0, a("CALL", 1, 3, 1),
    ]),
    a("RETURN", 0, 1),
  ]};
writeFileSync(new URL("dup-step.luauc", import.meta.url), writeBytecode(root, {version: 6, typesVersion: 1}));
