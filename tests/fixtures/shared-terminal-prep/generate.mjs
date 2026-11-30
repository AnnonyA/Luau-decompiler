import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";

const a = (op, A, B = 0, C = 0) => abc(Opcode[op], A, B, C);
const j = (op, A, D) => ad(Opcode[op], A, D);
const n = (register, value) => j("LOADN", register, value);
const str = value => ({kind: "string", value});

function program(shared) {
  const worker = {
    maxStackSize: 8, numParams: 2, numUpvalues: 0, constants: [str("print"), str("bypass")],
    instructions: [
      n(4, 42), a("LOADNIL", 5),
      j("JUMPIFNOT", 0, 6),            // 2 -> 9 (does not initialize R1..R3)
      n(3, 1), n(2, 1),
      j("FORNPREP", 1, 10),            // 5 -> 16 if empty; otherwise return
      a("RETURN", 4, 3),               // 6: body and, in the shared case, direct exit
      j("FORNLOOP", 1, -2),            // 7 -> 6; unreachable iteration marker
      j("JUMP", 0, 7),                 // 8 -> 16
      a("GETGLOBAL", 6), 0, j("LOADK", 7, 1),
      a("CALL", 6, 2, 1),
      ...(shared ? [j("JUMP", 0, -8), a("NOP", 0), a("NOP", 0)] : [n(4, 99), a("RETURN", 4, 3), a("NOP", 0)]),
      n(4, 71), a("RETURN", 4, 3),      // 16: independently observable exhaustion
    ],
  };
  const call = (flag, limit) => [
    a("GETGLOBAL", 0), 0, j("NEWCLOSURE", 1, 0),
    a("LOADB", 2, flag), n(3, limit), a("CALL", 1, 3, 0), a("CALL", 0, 0, 1),
  ];
  return {maxStackSize: 4, numParams: 0, numUpvalues: 0, constants: [str("print")], children: [worker],
    instructions: [...call(0, 0), ...call(1, 2), ...call(1, 0), a("RETURN", 0, 1)]};
}
for (const [id, shared] of [["shared-terminal-prep", true], ["separate-terminal-prep", false]]) {
  writeFileSync(new URL(id + ".luauc", import.meta.url),
    writeBytecode(program(shared), {version: 6, typesVersion: 1}));
}
