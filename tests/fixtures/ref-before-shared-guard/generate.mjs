import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {CaptureType, Opcode} from "../../../dist/decode/Opcode.js";

const a = (op, A, B = 0, C = 0) => abc(Opcode[op], A, B, C);
const j = (op, A, D) => ad(Opcode[op], A, D);
const reader = {maxStackSize: 2, numParams: 0, numUpvalues: 1,
  instructions: [a("GETUPVAL", 0), a("LOADNIL", 1), a("RETURN", 0, 3)]};
const opening = [
  j("NEWCLOSURE", 5, 0), a("CAPTURE", CaptureType.REF, 0),
  a("SUBK", 0, 0, 0), j("LOADK", 6, 1),
];
const build = {maxStackSize: 7, numParams: 1, numUpvalues: 0, children: [reader],
  constants: [{kind:"number", value:2}, {kind:"number", value:4}],
  instructions: [
    a("NEWTABLE", 1), 0, j("LOADN", 2, 3), j("LOADN", 3, 1), j("LOADN", 4, 1), j("FORNPREP", 2, 16),
    ...opening, j("JUMPIFLT", 6, 2), 0, j("JUMP", 0, 9), a("SETTABLE", 5, 1, 4),
    j("FORNLOOP", 2, 1), j("JUMP", 0, 6), ...opening, j("JUMP", 0, -11), a("NOP", 0),
    a("CLOSEUPVALS", 0), a("RETURN", 1, 2),
  ]};
const root = {maxStackSize: 7, numParams: 0, numUpvalues: 0, isVararg: true, children: [build],
  constants: [{kind:"string", value:"print"}], instructions: [
    a("PREPVARARGS", 0), j("NEWCLOSURE", 0, 0), j("LOADN", 1, 9), a("CALL", 0, 2, 2),
    a("GETTABLEN", 1, 0, 0), a("GETTABLEN", 2, 0, 1),
    j("JUMPIFEQ", 1, 2), 2, a("LOADB", 2, 0, 1), a("LOADB", 2, 1),
    a("GETGLOBAL", 1), 0, a("CALL", 1, 2, 1),
    ...[0, 1].flatMap(i => [
      a("GETTABLEN", 2, 0, i), a("CALL", 2, 1, 3), a("GETGLOBAL", 1), 0, a("CALL", 1, 3, 1),
    ]),
    a("GETTABLEN", 2, 0, 2), a("GETGLOBAL", 1), 0, a("CALL", 1, 2, 1), a("RETURN", 0, 1),
  ]};
writeFileSync(new URL("ref-guard.luauc", import.meta.url), writeBytecode(root, {version: 6, typesVersion: 1}));
