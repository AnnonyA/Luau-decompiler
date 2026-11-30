import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {BuiltinFunction, Opcode} from "../../../dist/decode/Opcode.js";

const a = (op, A, B = 0, C = 0) => abc(Opcode[op], A, B, C);
const j = (op, A, D) => ad(Opcode[op], A, D);
const text = value => ({kind: "string", value});
const number = value => ({kind: "number", value});
const n = (r, v) => j("LOADN", r, v);

function worker(different) {
  const code = [], labels = new Map(), fix = [];
  const put = (...words) => code.push(...words);
  const mark = name => labels.set(name, code.length);
  const jump = (op, A, label, aux) => {
    fix.push([code.length, op, A, label]); put(0); if (aux !== undefined) put(aux);
  };
  const packet = expected => {
    put(a("NEWTABLE", 4), 1, j("LOADK", 6, 0),
      a("FASTCALL1", BuiltinFunction.SELECT_VARARG, 6, 3), j("GETIMPORT", 5, 2), 0x40100000,
      a("GETVARARGS", 7, 0), a("CALL", 5, 0, 2));
    jump("JUMPXEQKN", 5, "common", (0x80000000 | expected) >>> 0);
    jump("JUMP", 0, "joinList");
  };
  put(a("PREPVARARGS", 0), n(0, 0), n(1, 3), n(2, 1), n(3, 1));
  jump("FORNPREP", 1, "done");
  packet(3);
  mark("joinList");
  put(a("SETLIST", 4, 5, 2), 1, a("GETTABLEN", 5, 4, 0), a("ADD", 0, 0, 5));
  mark("common"); jump("FORNLOOP", 1, "repeat");
  jump("JUMP", 0, "done");
  mark("repeat"); packet(different ? 4 : 3);
  mark("done"); put(a("LOADNIL", 1), a("RETURN", 0, 3));
  for (const [pc, op, A, label] of fix) code[pc] = j(op, A, labels.get(label) - pc - 1);
  return {maxStackSize: 11, numParams: 0, numUpvalues: 0, isVararg: true,
    constants: [text("#"), text("select"), {kind: "import", path: ["select"]}, number(4), number(3)], instructions: code};
}
const fallback = {maxStackSize: 10, numParams: 1, numUpvalues: 0, isVararg: true,
  constants: [text("print"), text("fallback")], instructions: [
    a("PREPVARARGS", 1), a("GETGLOBAL", 2), 0, j("LOADK", 3, 1), a("MOVE", 4, 0),
    a("GETVARARGS", 5, 0), a("CALL", 2, 0, 1), n(0, 7), a("RETURN", 0, 2),
  ]};
const run = [
  a("MOVE", 1, 0), n(2, 10), a("LOADNIL", 3), j("LOADK", 4, 3), a("LOADNIL", 5),
  a("CALL", 1, 5, 3), a("GETGLOBAL", 3), 0, a("MOVE", 4, 1), a("MOVE", 5, 2), a("CALL", 3, 3, 1),
];
function root(different) {
  return {maxStackSize: 8, numParams: 0, numUpvalues: 0, children: [worker(different), fallback],
    constants: ["print", "getfenv", "select", "tail"].map(text), instructions: [
      j("NEWCLOSURE", 0, 0), ...run,
      a("GETGLOBAL", 1), 1, a("CALL", 1, 1, 2), j("NEWCLOSURE", 1, 1), a("SETGLOBAL", 1), 2,
      ...run, a("RETURN", 0, 1),
    ]};
}
for (const [id, different] of [["peeled-table-prefix", false], ["different-table-prefix-test", true]]) {
  writeFileSync(new URL(id + ".luauc", import.meta.url),
    writeBytecode(root(different), {version: 6, typesVersion: 1}));
}
