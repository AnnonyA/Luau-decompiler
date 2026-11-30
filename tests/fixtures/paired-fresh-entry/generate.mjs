import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {CaptureType, Opcode} from "../../../dist/decode/Opcode.js";

const a = (op, A, B = 0, C = 0) => abc(Opcode[op], A, B, C);
const j = (op, A, D) => ad(Opcode[op], A, D);
const thunk = {maxStackSize: 1, numParams: 0, numUpvalues: 1,
  instructions: [a("GETUPVAL", 0), a("RETURN", 0, 2)]};
{
  const build = {maxStackSize: 6, numParams: 1, numUpvalues: 0, children: [thunk],
    instructions: [
      j("LOADN", 1, 3), j("LOADN", 2, 1), j("LOADN", 3, 1), j("FORNPREP", 1, 9),
      j("NEWCLOSURE", 4, 0), a("CAPTURE", CaptureType.VAL, 0), // First iteration.
      j("NEWCLOSURE", 5, 0), a("CAPTURE", CaptureType.VAL, 4), // Actual shared closure.
      j("FORNLOOP", 1, 1), j("JUMP", 0, 3),
      j("NEWCLOSURE", 4, 0), a("CAPTURE", CaptureType.VAL, 0), j("JUMP", 0, -7),
      a("RETURN", 4, 3),
    ]};
  const root = {maxStackSize: 11, numParams: 0, numUpvalues: 0, isVararg: true,
    children: [build], constants: [{kind: "string", value: "print"}],
    instructions: [
      a("PREPVARARGS", 0), j("NEWCLOSURE", 0, 0),
      a("MOVE", 1, 0), j("LOADN", 2, 42), a("CALL", 1, 2, 3),
      a("MOVE", 3, 0), j("LOADN", 4, 7), a("CALL", 3, 2, 3),
      a("MOVE", 5, 2), a("CALL", 5, 1, 2),
      j("JUMPIFEQ", 1, 2), 5, a("LOADB", 6, 0, 1), a("LOADB", 6, 1),
      j("JUMPIFEQ", 1, 2), 3, a("LOADB", 7, 0, 1), a("LOADB", 7, 1),
      a("MOVE", 8, 5), a("CALL", 8, 1, 2), a("MOVE", 9, 3), a("CALL", 9, 1, 2),
      a("GETGLOBAL", 5), 0, a("LOADNIL", 10), a("CALL", 5, 6, 1), a("RETURN", 0, 1),
    ]};
  writeFileSync(new URL("paired-fresh.luauc", import.meta.url), writeBytecode(root, {version: 6, typesVersion: 1}));
}
