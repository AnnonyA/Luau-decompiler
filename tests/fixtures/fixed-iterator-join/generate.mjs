import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";

const a = (op, A, B = 0, C = 0) => abc(Opcode[op], A, B, C);
const j = (op, A, D) => ad(Opcode[op], A, D);
const strings = (...values) => values.map(value => ({kind:"string", value}));
const worker = {maxStackSize: 11, numParams: 3, numUpvalues: 0, constants: strings("print"), instructions: [
  j("JUMPIFNOT", 0, 3),
  a("MOVE", 3, 1), a("CALL", 3, 1, 4), j("JUMP", 0, 2),
  a("MOVE", 3, 2), a("CALL", 3, 1, 4), j("FORGPREP", 3, 5),
  a("GETGLOBAL", 8), 0, a("MOVE", 9, 6), a("MOVE", 10, 7), a("CALL", 8, 3, 1),
  j("FORGLOOP", 3, -6), 2, a("RETURN", 0, 1),
]};
const factory = (name, state) => ({maxStackSize: 3, numParams: 0, numUpvalues: 0,
  children: [{maxStackSize: 2, numParams: 2, numUpvalues: 0, instructions: [
    j("JUMPIF", 1, 2), a("LOADNIL", 1), a("RETURN", 0, 3), a("RETURN", 0, 1),
  ]}], constants: strings("print", name), instructions: [
    a("GETGLOBAL", 0), 0, j("LOADK", 1, 1), a("CALL", 0, 2, 1),
    j("NEWCLOSURE", 0, 0), j("LOADN", 1, state), a("LOADNIL", 2), a("RETURN", 0, 4),
]});
const root = {maxStackSize: 7, numParams: 0, numUpvalues: 0, isVararg: true,
  children: [worker, factory("left factory", 17), factory("right factory", 23)], instructions: [
    a("PREPVARARGS", 0), j("NEWCLOSURE", 0, 0), j("NEWCLOSURE", 1, 1), j("NEWCLOSURE", 2, 2),
    ...[1, 0].flatMap(flag => [a("MOVE", 3, 0), a("LOADB", 4, flag), a("MOVE", 5, 1), a("MOVE", 6, 2), a("CALL", 3, 4, 1)]),
    a("RETURN", 0, 1),
]};
writeFileSync(new URL("fixed-iterator-join.luauc", import.meta.url), writeBytecode(root, {version: 6, typesVersion: 1}));
