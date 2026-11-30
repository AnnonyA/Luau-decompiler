import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {BuiltinFunction, CaptureType, Opcode} from "../../../dist/decode/Opcode.js";

const a = (op, A, B = 0, C = 0) => abc(Opcode[op], A, B, C);
const j = (op, A, D) => ad(Opcode[op], A, D);
const reader = {maxStackSize: 2, numParams: 0, numUpvalues: 1,
  instructions: [a("GETUPVAL", 0), a("LOADNIL", 1), a("RETURN", 0, 3)]};
const opening = [
  a("FASTCALL2K", BuiltinFunction.TABLE_INSERT, 0, 5), 2,
  a("MOVE", 6, 0), j("LOADK", 7, 2), j("GETIMPORT", 5, 3), 0x80000400, a("CALL", 5, 3, 1),
  a("NOP", 0), j("LOADN", 5, 10), j("NEWCLOSURE", 6, 0), a("CAPTURE", CaptureType.REF, 5),
];
const build = {maxStackSize: 8, numParams: 2, numUpvalues: 0, children: [reader],
  constants: [...["table", "insert", "push"].map(value => ({kind:"string",value})), {kind:"import",path:["table","insert"]}],
  instructions: [
    j("LOADN", 2, 3), j("LOADN", 3, 1), j("LOADN", 4, 1), j("FORNPREP", 2, 28),
    ...opening, a("ADD", 5, 5, 4), a("SETTABLE", 6, 1, 4), a("CLOSEUPVALS", 5),
    j("FORNLOOP", 2, 1), j("JUMP", 0, 12), ...opening, j("JUMP", 0, -17), a("RETURN", 0, 1),
  ]};
const root = {maxStackSize: 6, numParams: 0, numUpvalues: 0, isVararg: true, children: [build],
  constants: [{kind:"string", value:"print"}], instructions: [
    a("PREPVARARGS", 0), a("NEWTABLE", 0), 0, a("NEWTABLE", 1), 0, j("NEWCLOSURE", 2, 0),
    a("MOVE", 3, 0), a("MOVE", 4, 1), a("CALL", 2, 3, 1),
    ...[0, 1, 2].flatMap(i => [
      a("GETTABLEN", 3, 0, i), a("GETTABLEN", 4, 1, i), a("CALL", 4, 1, 3),
      a("GETGLOBAL", 2), 0, a("CALL", 2, 4, 1),
    ]),
    a("RETURN", 0, 1),
  ]};
writeFileSync(new URL("fast-ref.luauc", import.meta.url), writeBytecode(root, {version: 6, typesVersion: 1}));
