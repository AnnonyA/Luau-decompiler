import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {CaptureType, Opcode} from "../../../dist/decode/Opcode.js";

const a = (op, A, B = 0, C = 0) => abc(Opcode[op], A, B, C);
const j = (op, A, D) => ad(Opcode[op], A, D);
const reader = {maxStackSize: 1, numParams: 0, numUpvalues: 1,
  instructions: [a("GETUPVAL", 0), a("RETURN", 0, 2)]};
const opening = [j("LOADN", 1, 4), j("NEWCLOSURE", 2, 0), a("CAPTURE", CaptureType.REF, 1),
  a("SUBK", 1, 1, 0), j("LOADK", 3, 1)];
const worker = {maxStackSize: 6, numParams: 1, numUpvalues: 0, children: [reader],
  constants: [{kind:"number",value:-2}, {kind:"number",value:100000}, {kind:"number",value:2},
    {kind:"string",value:"print"}, {kind:"string",value:"only-first"}],
  instructions: [
    j("JUMPIFNOT", 0, 13), a("GETGLOBAL", 4), 3, j("LOADK", 5, 4), a("CALL", 4, 2, 1),
    ...opening, j("JUMPIFLT", 3, 11), 1, a("ADDK", 1, 1, 2), j("JUMP", 0, 8),
    ...opening, j("JUMPIFLT", 3, 2), 1, j("JUMP", 0, -10),
    a("MOVE", 3, 1), a("MOVE", 4, 2), a("CALL", 4, 1, 2), a("LOADNIL", 5), a("CLOSEUPVALS", 1), a("RETURN", 3, 4),
  ]};
const root = {maxStackSize: 6, numParams: 0, numUpvalues: 0, isVararg: true, children: [worker],
  constants: [{kind:"string",value:"print"}], instructions: [
    a("PREPVARARGS", 0), j("NEWCLOSURE", 0, 0),
    ...[1, 0].flatMap(flag => [
      a("MOVE", 2, 0), a("LOADB", 3, flag), a("CALL", 2, 2, 4), a("GETGLOBAL", 1), 0, a("CALL", 1, 4, 1),
    ]),
    a("RETURN", 0, 1),
  ]};
writeFileSync(new URL("ref-diamond.luauc", import.meta.url), writeBytecode(root, {version: 6, typesVersion: 1}));
