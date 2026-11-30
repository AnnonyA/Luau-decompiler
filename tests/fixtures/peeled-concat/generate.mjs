import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";

const a = (op, A, B = 0, C = 0) => abc(Opcode[op], A, B, C);
const j = (op, A, D) => ad(Opcode[op], A, D);
const n = (r, v) => j("LOADN", r, v);

function root(different) {
  const code = [], labels = new Map(), fix = [];
  const put = (...words) => code.push(...words);
  const mark = name => labels.set(name, code.length);
  const jump = (op, A, label) => { fix.push([code.length, op, A, label]); put(0); };
  const packet = changed => [
    a("NEWTABLE", 4), 1, j("LOADK", 5, changed ? 1 : 0), a("MOVE", 6, 3), a("CONCAT", 5, 5, 6),
  ];
  put(n(1, 3), n(2, 1), n(3, 1));
  jump("FORNPREP", 1, "done");
  put(...packet(false));
  mark("common");
  put(a("SETLIST", 4, 5, 2), 1, a("GETGLOBAL", 6), 2, a("GETTABLEN", 7, 4, 0),
    a("LOADNIL", 8), a("CALL", 6, 3, 1));
  jump("FORNLOOP", 1, "repeat");
  jump("JUMP", 0, "done");
  mark("repeat"); put(...packet(different)); jump("JUMP", 0, "common");
  mark("done"); put(a("RETURN", 0, 1));
  for (const [pc, op, A, label] of fix) code[pc] = j(op, A, labels.get(label) - pc - 1);
  return {maxStackSize: 9, numParams: 0, numUpvalues: 0,
    constants: ["x", "y", "print"].map(value => ({kind: "string", value})),
    instructions: code};
}
for (const [id, different] of [["peeled-concat", false], ["different-concat-prefix", true]]) {
  writeFileSync(new URL(id + ".luauc", import.meta.url),
    writeBytecode(root(different), {version: 6, typesVersion: 1}));
}
