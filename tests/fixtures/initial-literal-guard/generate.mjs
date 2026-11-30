import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";

const a = (op, A, B = 0, C = 0) => abc(Opcode[op], A, B, C);
const j = (op, A, D) => ad(Opcode[op], A, D);
const root = {
  maxStackSize: 6, numParams: 0, numUpvalues: 0,
  constants: [{kind: "number", value: 1}, {kind: "string", value: "print"}],
  instructions: [
    j("LOADN", 0, 0), j("LOADN", 1, 3), j("LOADN", 2, 1), j("LOADN", 3, 1), j("FORNPREP", 1, 12),
    j("LOADN", 4, 0), j("LOADN", 5, 1), j("JUMPIFNOTLT", 4, 5), 5,
    a("ADDK", 4, 4, 0), j("LOADN", 5, 42), a("ADDK", 0, 0, 0), j("JUMPBACK", 0, -7),
    j("FORNLOOP", 1, 1), j("JUMP", 0, 2), j("LOADN", 4, 0), j("JUMP", 0, -8),
    a("GETGLOBAL", 1), 1, a("MOVE", 2, 0), a("LOADNIL", 3), a("CALL", 1, 3, 1), a("RETURN", 0, 1),
  ],
};
writeFileSync(new URL("initial-literal-guard.luauc", import.meta.url),
  writeBytecode(root, {version: 6, typesVersion: 1}));
