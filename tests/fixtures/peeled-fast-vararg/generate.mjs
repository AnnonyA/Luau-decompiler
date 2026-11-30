import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {BuiltinFunction, Opcode} from "../../../dist/decode/Opcode.js";

const a = (op, A, B = 0, C = 0) => abc(Opcode[op], A, B, C);
const j = (op, A, D) => ad(Opcode[op], A, D);
const open = (selector) => [
  a("FASTCALL1", BuiltinFunction.SELECT_VARARG, 4, 4),
  j("GETIMPORT", 5, 2), 0x40100000, a("MOVE",6,selector), a("GETVARARGS", 7, 0), a("CALL", 5, 0, 2),
];
const worker = (different) => ({maxStackSize: 12, numParams: 0, numUpvalues: 0, isVararg: true,
  constants: [{kind:"string", value:"#"}, {kind:"string", value:"select"}, {kind:"import", path:["select"]}],
  instructions: [
    a("PREPVARARGS", 0), j("LOADN", 0, 0), j("LOADN", 1, 3), j("LOADN", 2, 1), j("LOADN", 3, 1),
    j("LOADK", 4, 0), j("FORNPREP", 1, 17), ...open(4), a("NOP", 0), a("ADD", 0, 0, 5),
    j("FORNLOOP", 1, 1), j("JUMP", 0, 7), ...open(different?3:4), j("JUMP", 0, -10), a("LOADNIL", 1), a("RETURN", 0, 3),
  ]});
const fallback = {maxStackSize: 10, numParams: 1, numUpvalues: 0, isVararg: true,
  constants: [{kind:"string", value:"print"}, {kind:"string", value:"fallback"}],
  instructions: [
    a("PREPVARARGS", 1), a("GETGLOBAL", 2), 0, j("LOADK", 3, 1), a("MOVE", 4, 0),
    a("GETVARARGS", 5, 0), a("CALL", 2, 0, 1), j("LOADN", 0, 7), a("RETURN", 0, 2),
  ]};
const run = [
  a("MOVE", 1, 0), j("LOADN", 2, 10), a("LOADNIL", 3), j("LOADK", 4, 3), a("LOADNIL", 5),
  a("CALL", 1, 5, 3), a("GETGLOBAL", 3), 0, a("MOVE", 4, 1), a("MOVE", 5, 2), a("CALL", 3, 3, 1),
];
const root = (different) => ({maxStackSize: 8, numParams: 0, numUpvalues: 0, isVararg: true, children: [worker(different), fallback],
  constants: ["print", "getfenv", "select", "tail"].map(value => ({kind:"string",value})),
  instructions: [
    a("PREPVARARGS", 0), j("NEWCLOSURE", 0, 0), ...run,
    a("GETGLOBAL", 1), 1, a("CALL", 1, 1, 2), j("NEWCLOSURE", 1, 1), a("SETGLOBAL", 1), 2,
    ...run, a("RETURN", 0, 1),
  ]});
for(const [id,different] of [["peeled-fast-vararg",false],["different-fast-vararg",true]]){
  writeFileSync(new URL(id+".luauc",import.meta.url),writeBytecode(root(different),{version:6,typesVersion:1}));
}
