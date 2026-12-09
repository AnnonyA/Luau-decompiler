import { expect, it } from "vitest";
import { abc, ad, Opcode, proto } from "./helpers.ts";
import { nativeChildOutput } from "./native-child-output.ts";

// A callback supplies the outer dispatch on each visit. Numeric prep and
// exhaustion both leave this arm; the other arm has its own observation.
const dispatch = proto({numParams: 3, maxStackSize: 11, instructions: [
  abc(Opcode.MOVE, 4, 0), abc(Opcode.CALL, 4, 1, 2), ad(Opcode.LOADN, 5, 1),
  ad(Opcode.JUMPIFEQ, 4, 9), 5,
  ad(Opcode.LOADN, 5, 2), ad(Opcode.JUMPIFNOTEQ, 4, 5), 5,
  abc(Opcode.MOVE, 6, 1), ad(Opcode.LOADN, 7, 99), abc(Opcode.CALL, 6, 2, 1),
  ad(Opcode.JUMPBACK, 0, -12), abc(Opcode.RETURN, 4, 2),
  abc(Opcode.MOVE, 6, 2), ad(Opcode.LOADN, 7, 1), ad(Opcode.LOADN, 8, 1),
  ad(Opcode.FORNPREP, 6, -17), abc(Opcode.MOVE, 9, 1), abc(Opcode.MOVE, 10, 8),
  abc(Opcode.CALL, 9, 2, 1), ad(Opcode.FORNLOOP, 6, -4), ad(Opcode.JUMPBACK, 0, -22),
]});

it("returns exhausted and zero-trip nested iterators to the outer dispatcher", () => {
  const stdout = nativeChildOutput(dispatch, `
    for _, n in {0, 2} do
      local ops = {1, 2, 3}
      local i = 0
      local function step() i += 1; return ops[i] end
      local function echo(v) print(v) end
      print("return", run(step, echo, n))
    end
  `);
  if (stdout !== undefined) expect(stdout).toBe("99\nreturn\t3\n1\n2\n99\nreturn\t3\n");
});
