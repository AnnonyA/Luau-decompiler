import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";

const a = (op, A, B = 0, C = 0) => abc(Opcode[op], A, B, C);
const j = (op, A, D) => ad(Opcode[op], A, D);

function root(reversed) {
  const code = [], labels = new Map(), fix = [];
  const put = (...words) => code.push(...words);
  const mark = name => labels.set(name, code.length);
  const jump = (op, A, label) => { fix.push([code.length, op, A, label]); put(0); };
  const guard = (taken, fall) => {
    put(a("MOVE", 4, 3), a("GETGLOBAL", 5), 0);
    jump("JUMPIFNOT", 5, taken);
    jump("JUMP", 0, fall);
  };
  put(j("LOADN", 0, 0), j("LOADN", 1, 3), j("LOADN", 2, 1), j("LOADN", 3, 1));
  jump("FORNPREP", 1, "done");
  guard("adjust", "shared");
  mark("adjust"); put(a("ADDK", 4, 4, 1));
  mark("shared"); put(a("ADD", 0, 0, 4));
  jump("FORNLOOP", 1, "repeat");
  jump("JUMP", 0, "done");
  mark("repeat");
  guard(reversed ? "shared" : "adjust", reversed ? "adjust" : "shared");
  mark("done");
  put(a("GETGLOBAL", 1), 0, a("MOVE", 2, 0), a("LOADNIL", 3),
    a("CALL", 1, 3, 1), a("RETURN", 0, 1));
  for (const [pc, op, A, name] of fix) code[pc] = j(op, A, labels.get(name) - pc - 1);
  return {maxStackSize: 6, numParams: 0, numUpvalues: 0,
    constants: [{kind: "string", value: "print"}, {kind: "number", value: 10}],
    instructions: code};
}
for (const [id, reversed] of [["peeled-move-guard", false], ["peeled-move-guard-reversed", true]]) {
  writeFileSync(new URL(id + ".luauc", import.meta.url),
    writeBytecode(root(reversed), {version: 6, typesVersion: 1}));
}
