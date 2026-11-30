import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {CaptureType, Opcode} from "../../../dist/decode/Opcode.js";

const a = (op, A, B = 0, C = 0) => abc(Opcode[op], A, B, C);
const j = (op, A, D) => ad(Opcode[op], A, D);
const n = (reg, value) => j("LOADN", reg, value);
const text = value => ({kind: "string", value});

function program(otherKey) {
  const method = {maxStackSize: 7, numParams: 3, numUpvalues: 0,
    constants: [text("print"), {kind: "number", value: 10}],
    instructions: [
      a("GETGLOBAL", 3), 0, a("MOVE", 4, 1), a("MOVE", 5, 2),
      a("LOADNIL", 6), a("CALL", 3, 4, 1), a("ADDK", 2, 2, 1), a("RETURN", 2, 2),
    ]};
  const entry = key => [
    a("GETUPVAL", 3, 0), j("LOADK", 6, 1), a("MOVE", 7, 2),
    a("NAMECALL", 4, 3), 0, a("CALL", 4, 4, 2), a("SETTABLEKS", 4, 3), key,
  ];
  const worker = {maxStackSize: 8, numParams: 0, numUpvalues: 1,
    constants: ["record", "tick", "last", "alt", "print"].map(text),
    instructions: [
      n(0, 3), n(1, 1), n(2, 1), j("FORNPREP", 0, 19), // 3 -> 23
      ...entry(2), j("FORNLOOP", 0, 1), j("JUMP", 0, 9), // 12 -> 14; 13 -> 23
      ...entry(otherKey ? 3 : 2), j("JUMP", 0, -11), // 22 -> 12
      a("GETUPVAL", 3, 0), a("GETGLOBAL", 0), 4,
      a("GETTABLEKS", 1, 3), 2, a("GETTABLEKS", 2, 3), 3,
      a("CALL", 0, 3, 1), a("RETURN", 0, 1),
    ]};
  return {maxStackSize: 4, numParams: 0, numUpvalues: 0, children: [method, worker],
    constants: [text("record")], instructions: [
      a("NEWTABLE", 0), 0, j("NEWCLOSURE", 1, 0), a("SETTABLEKS", 1, 0), 0,
      j("NEWCLOSURE", 1, 1), a("CAPTURE", CaptureType.VAL, 0), a("CALL", 1, 1, 1), a("RETURN", 0, 1),
    ]};
}
for (const [id, otherKey] of [["peeled-upvalue-prelude", false], ["different-upvalue-store-key", true]]) {
  writeFileSync(new URL(id + ".luauc", import.meta.url),
    writeBytecode(program(otherKey), {version: 6, typesVersion: 1}));
}
