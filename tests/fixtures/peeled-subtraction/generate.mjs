import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {CaptureType, Opcode} from "../../../dist/decode/Opcode.js";

const a = (op, A, B = 0, C = 0) => abc(Opcode[op], A, B, C);
const j = (op, A, D) => ad(Opcode[op], A, D);
const n = (reg, value) => j("LOADN", reg, value);

function program(mode) {
  const child = {maxStackSize: 2, numParams: 0, numUpvalues: 1, constants: [{kind: "number", value: 1}],
    instructions: [a("GETUPVAL", 0, 0), a("ADDK", 0, 0, 0), a("SETUPVAL", 0, 0), a("RETURN", 0, 2)]};
  const body = repeated => [
    a("MULK", 4, 3, 0), j("NEWCLOSURE", 5, 0), a("CAPTURE", CaptureType.REF, 4),
    a("SETTABLE", 5, 0, 3),
    mode === "immediate" ? a("SUBK", 4, 4, 2) : a("SUB", 4, 4, repeated && mode === "different" ? 2 : 3),
    a("CLOSEUPVALS", 4),
  ];
  const evaluate = (output, index) => [a("GETTABLEN", output, 0, index), a("CALL", output, 1, 2)];
  return {maxStackSize: 11, numParams: 0, numUpvalues: 0, children: [child],
    constants: [{kind: "number", value: 10}, {kind: "string", value: "print"}, {kind: "number", value: 2}],
    instructions: [
      a("NEWTABLE", 0), 3, n(1, 3), n(2, 1), n(3, 1),
      j("FORNPREP", 1, 15), // 5 -> 21
      ...body(false),
      j("FORNLOOP", 1, 1),  // 12 -> 14
      j("JUMP", 0, 7),      // 13 -> 21
      ...body(true),
      j("JUMP", 0, -9),     // 20 -> 12
      a("CLOSEUPVALS", 4), a("GETGLOBAL", 6), 1,
      ...evaluate(7, 0), ...evaluate(8, 1), ...evaluate(9, 2), a("LOADNIL", 10),
      a("CALL", 6, 5, 1), a("RETURN", 0, 1),
    ],
  };
}
for (const [id, mode] of [
  ["peeled-subtraction", "register"], ["peeled-subtraction-immediate", "immediate"],
  ["different-subtraction-operand", "different"],
]) {
  writeFileSync(new URL(id + ".luauc", import.meta.url),
    writeBytecode(program(mode), {version: 6, typesVersion: 1}));
}
