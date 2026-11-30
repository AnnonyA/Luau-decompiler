import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";

const a = (op, A, B = 0, C = 0) => abc(Opcode[op], A, B, C);
const j = (op, A, D) => ad(Opcode[op], A, D);
const n = (reg, value) => j("LOADN", reg, value);

function root(observed) {
  const code = [], labels = new Map(), fix = [];
  const put = (...words) => code.push(...words);
  const mark = name => labels.set(name, code.length);
  const jump = (op, A, label, aux) => {
    fix.push([code.length, op, A, label]); put(0); if (aux !== undefined) put(aux);
  };
  put(n(0, 0), n(1, 3), n(2, 1), n(3, 1));
  jump("FORNPREP", 1, "done");
  mark("initial"); put(j("LOADK", 4, 0));
  mark("test"); put(j("LOADK", 5, 1));
  jump("JUMPIFNOTLT", 4, "exit", 5);
  mark("body");
  if (observed) put(a("ADD", 0, 0, 5));
  put(n(5, 42), a("ADD", 0, 0, 5), a("ADDK", 4, 4, 2), a("ADDK", 0, 0, 3));
  jump("JUMPBACK", 0, "test");
  mark("exit"); put(n(5, 77), a("ADDK", 0, 0, 2));
  jump("FORNLOOP", 1, "repeated");
  jump("JUMP", 0, "done");
  mark("repeated"); put(j("LOADK", 4, 0)); jump("JUMP", 0, "body");
  mark("done"); put(a("GETGLOBAL", 1), 4, a("MOVE", 2, 0),
    a("LOADNIL", 3), a("CALL", 1, 3, 1), a("RETURN", 0, 1));
  for (const [pc, op, A, label] of fix) code[pc] = j(op, A, labels.get(label) - pc - 1);
  return {maxStackSize: 7, numParams: 0, numUpvalues: 0, constants: [
    ...[0, 2, 1, 10].map(value => ({kind: "number", value})), {kind: "string", value: "print"},
  ], instructions: code};
}
for (const [id, observed] of [["peeled-inner-test", false], ["observed-inner-test-bound", true]]) {
  writeFileSync(new URL(id + ".luauc", import.meta.url),
    writeBytecode(root(observed), {version: 6, typesVersion: 1}));
}
