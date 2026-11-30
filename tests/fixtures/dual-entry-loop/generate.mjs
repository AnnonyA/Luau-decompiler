// Run after npm run build. The compiler cannot express two entries into a loop in source.
import { writeFileSync } from "node:fs";
import { abc, ad, writeBytecode } from "../../../dist/decode/BytecodeWriter.js";
import { encodeE, Opcode as O } from "../../../dist/decode/Opcode.js";

const loop = {
  numParams: 3, maxStackSize: 5, constants: [{kind: "number", value: 1}],
  instructions: [
    ad(O.JUMPIF, 0, 2),        // direct -> 3
    abc(O.MOVE, 3, 1),
    encodeE(O.JUMPX, 3),       // checked -> 6 (poll)
    abc(O.MOVE, 3, 1),
    abc(O.ADDK, 3, 3, 0),      // 4: body
    ad(O.JUMPBACK, 0, 0),      // 5 -> 6 (poll even at offset zero)
    ad(O.JUMPIFNOTLT, 3, 2), 2, // 6: count >= bound -> 9
    encodeE(O.JUMPX, -5),      // 8 -> 4 (poll)
    abc(O.LOADNIL, 4),
    abc(O.RETURN, 3, 3),       // count, nil
  ],
};
const instructions = [ad(O.NEWCLOSURE, 0, 0)];
for (const [direct, start] of [[true, 0], [false, 0], [true, 2], [false, 2]]) {
  instructions.push(
    abc(O.GETGLOBAL, 1), 0, abc(O.MOVE, 2, 0),
    abc(O.LOADB, 3, Number(direct)), ad(O.LOADN, 4, start), ad(O.LOADN, 5, 2),
    abc(O.CALL, 2, 4, 0), abc(O.CALL, 1, 0, 1),
  );
}
instructions.push(abc(O.RETURN, 0, 1));
const bytes = writeBytecode({
  instructions, maxStackSize: 6, children: [loop], constants: [{kind: "string", value: "print"}],
}, {version: 6, typesVersion: 1});
writeFileSync(new URL("dual-entry.luauc", import.meta.url), bytes);
