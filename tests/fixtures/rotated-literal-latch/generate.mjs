import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";

const a = (op, A, B = 0, C = 0) => abc(Opcode[op], A, B, C);
const j = (op, A, D) => ad(Opcode[op], A, D);
const str = value => ({kind: "string", value});
const num = value => ({kind: "number", value});
const worker = {
  maxStackSize: 4, numParams: 1, numUpvalues: 0, constants: [num(1),str("print"),num(3)],
  instructions: [
    j("LOADN", 1, 0), j("JUMPIF", 0, 1), j("JUMP", 0, 1), j("JUMP", 0, 6),
    a("ADDK", 1, 1, 0), a("GETGLOBAL", 2), 1, a("MOVE", 3, 1), a("CALL", 2, 2, 1),
    j("JUMPBACK", 0, 0), j("LOADK", 2, 2), j("JUMPIFLT", 1, -8), 2, a("RETURN", 1, 2),
  ],
};
const root = {
  maxStackSize: 4, numParams: 0, numUpvalues: 0, children: [worker], constants: [str("print")],
  instructions: [
    j("NEWCLOSURE", 0, 0),
    ...[0,1].flatMap(side => [
      a("MOVE", 2, 0), a("LOADB", 3, side), a("CALL", 2, 2, 2), a("LOADNIL", 3),
      a("GETGLOBAL", 1), 0, a("CALL", 1, 3, 1),
    ]),
    a("RETURN", 0, 1),
  ],
};
writeFileSync(new URL("rotated-latch.luauc", import.meta.url), writeBytecode(root, {version: 6, typesVersion: 1}));
