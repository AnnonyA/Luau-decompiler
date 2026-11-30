import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";

const a = (op, A, B = 0, C = 0) => abc(Opcode[op], A, B, C);
const j = (op, A, D) => ad(Opcode[op], A, D);
const strings = (...values) => values.map(value => ({kind: "string", value}));
const worker = {
  maxStackSize: 7, numParams: 2, numUpvalues: 0, constants: strings("print", "left", "right"),
  instructions: [
    a("MOVE", 2, 0), j("LOADN", 3, 1), j("LOADN", 4, 1), j("FORNPREP", 2, 9),
    j("JUMPIFNOT", 1, 4), a("GETGLOBAL", 5), 0, j("LOADK", 6, 1), j("JUMP", 0, 3),
    a("GETGLOBAL", 5), 0, j("LOADK", 6, 2), a("CALL", 5, 2, 1),
    j("LOADN", 2, 43), a("LOADNIL", 3), a("RETURN", 2, 3),
  ],
};
const root = {
  maxStackSize: 5, numParams: 0, numUpvalues: 0, children: [worker], constants: strings("print", "pcall", "not numeric"),
  instructions: [
    j("NEWCLOSURE", 0, 0),
    ...[[2,1],[2,0],[0,1]].flatMap(([limit, side]) => [
      a("MOVE", 2, 0), j("LOADN", 3, limit), a("LOADB", 4, side), a("CALL", 2, 3, 3),
      a("GETGLOBAL", 1), 0, a("CALL", 1, 3, 1),
    ]),
    a("GETGLOBAL", 1), 1, a("MOVE", 2, 0), j("LOADK", 3, 2), a("LOADB", 4, 1), a("CALL", 1, 4, 2),
    a("GETGLOBAL", 0), 0, a("CALL", 0, 2, 1), a("RETURN", 0, 1),
  ],
};
writeFileSync(new URL("step-less-body.luauc", import.meta.url), writeBytecode(root, {version: 6, typesVersion: 1}));
