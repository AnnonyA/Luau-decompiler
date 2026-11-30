import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {BuiltinFunction, Opcode} from "../../../dist/decode/Opcode.js";

const a = (op, A, B = 0, C = 0) => abc(Opcode[op], A, B, C);
const j = (op, A, D) => ad(Opcode[op], A, D);
const n = (reg, value) => j("LOADN", reg, value);
const text = value => ({kind: "string", value});

function root(different) {
  const code = [], labels = new Map(), fix = [];
  const put = (...words) => code.push(...words);
  const mark = name => labels.set(name, code.length);
  const jump = (op, A, label, aux) => {
    fix.push([code.length, op, A, label]); put(0); if (aux !== undefined) put(aux);
  };
  const packet = (reg, take, fall) => {
    put(a("FASTCALL1", BuiltinFunction.TYPE, 3, 3), a("MOVE", 7, 3),
      j("GETIMPORT", 6, 1), 0x40000000, a("CALL", 6, 2, 2));
    jump("JUMPIFNOTEQ", 6, take, reg);
    jump("JUMP", 0, fall);
  };
  put(n(0, 0), n(1, 3), n(2, 1), n(3, 1), j("LOADK", 4, 2), j("LOADK", 5, 3));
  jump("FORNPREP", 1, "done");
  packet(4, "shared", "extra");
  mark("extra"); put(a("ADDK", 0, 0, 4));
  mark("shared"); put(a("ADDK", 0, 0, 5)); jump("FORNLOOP", 1, "repeat");
  jump("JUMP", 0, "done");
  mark("repeat"); packet(different ? 5 : 4, "shared", "extra");
  mark("done"); put(a("GETGLOBAL", 1), 6, a("MOVE", 2, 0), a("LOADNIL", 3),
    a("CALL", 1, 3, 1), a("RETURN", 0, 1));
  for (const [pc, op, A, label] of fix) code[pc] = j(op, A, labels.get(label) - pc - 1);
  return {maxStackSize: 9, numParams: 0, numUpvalues: 0, constants: [
    text("type"), {kind: "import", path: ["type"]}, text("number"), text("string"),
    {kind: "number", value: 10}, {kind: "number", value: 1}, text("print"),
  ], instructions: code};
}
for (const [id, different] of [["peeled-fixed-fastcall", false], ["different-fastcall-guard-operand", true]]) {
  writeFileSync(new URL(id + ".luauc", import.meta.url),
    writeBytecode(root(different), {version: 6, typesVersion: 1}));
}
