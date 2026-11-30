import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";

const a = (op, A, B = 0, C = 0) => abc(Opcode[op], A, B, C);
const j = (op, A, D) => ad(Opcode[op], A, D);
const n = (register, value) => j("LOADN", register, value);

for (const [id, mode] of [
  ["peeled-newtable", "move"], ["different-newtable-input", "different value"],
  ["peeled-newtable-negation", "negation"], ["peeled-newtable-multiply", "multiply"],
  ["different-newtable-negation", "different negation"],
]) {
  const value = repeated => mode === "multiply" ? a("MUL", 5, 3, 3) :
    mode.includes("negation") ? a("MINUS", 5, repeated && mode.startsWith("different") ? 2 : 3) :
    mode === "different value" && repeated ? n(5, 99) : a("MOVE", 5, 3);
  const root = {
    maxStackSize: 10, numParams: 0, numUpvalues: 0, constants: [{kind: "string", value: "print"}],
    instructions: [
      a("NEWTABLE", 0), 2, n(1, 2), n(2, 1), n(3, 1),
      j("FORNPREP", 1, 12), // 5 -> 18
      a("NEWTABLE", 4), 1, value(false),
      a("SETLIST", 4, 5, 2), 1, a("SETTABLE", 4, 0, 3),
      j("FORNLOOP", 1, 1), // 12 -> 14
      j("JUMP", 0, 4),    // 13 -> 18
      a("NEWTABLE", 4), 1, value(true),
      j("JUMP", 0, -9),   // 17 -> 9: shared list fill and store
      a("GETTABLEN", 4, 0, 0), a("GETTABLEN", 5, 0, 1),
      j("JUMPIFEQ", 4, 2), 5, a("LOADB", 6, 0, 1), a("LOADB", 6, 1),
      a("GETGLOBAL", 0), 0, a("GETTABLEN", 1, 4, 0), a("GETTABLEN", 2, 5, 0),
      a("MOVE", 3, 6), a("LOADNIL", 4), a("CALL", 0, 5, 1), a("RETURN", 0, 1),
    ],
  };
  writeFileSync(new URL(id + ".luauc", import.meta.url),
    writeBytecode(root, {version: 6, typesVersion: 1}));
}
