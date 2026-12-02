import { expect, it } from "vitest";
import { abc, ad, CaptureType, Opcode, proto, sourceOf } from "./helpers.ts";

it.each(["open", "closed"] as const)("exports the final write without changing the %s cell", mode => {
  const source = sourceOf(proto({maxStackSize: 8, numParams: 1,
    children: [proto({numUpvalues: 1, instructions: [
      abc(Opcode.GETUPVAL, 0, 0), abc(Opcode.RETURN, 0, 2),
    ]})],
    instructions: [
      ad(Opcode.LOADN, 1, 4), ad(Opcode.LOADN, 2, 1), ad(Opcode.LOADN, 3, 3),
      ad(Opcode.FORNPREP, 1, 8), // alternate zero-trip continuation
      abc(Opcode.MOVE, 0, 3), ad(Opcode.NEWCLOSURE, 4, 0),
      abc(Opcode.CAPTURE, CaptureType.REF, 0),
      mode === "closed" ? abc(Opcode.CLOSEUPVALS, 0) : abc(Opcode.NOP, 0),
      abc(Opcode.ADD, 0, 0, 3),
      ad(Opcode.FORNLOOP, 1, -6),
      abc(Opcode.MOVE, 5, 0), abc(Opcode.RETURN, 5, 2),
      abc(Opcode.RETURN, 0, 2),
    ],
  }));
  if (mode === "open") {
    expect(source).toMatch(/local (\w+)\nfor (\w+) = 3, 4 do\n +local (\w+) = \2\n[\s\S]*?return \3\n[\s\S]*?\3 \+= \2\n +\1 = \3\nend\nreturn \1\b/);
  } else {
    // Closing before the final write leaves the old cell visible to its
    // closure; the final ADD writes the register's new owner.
    expect(source).toMatch(/local (\w+)\nfor (\w+) = 3, 4 do\n +local (\w+)\n[\s\S]*?return \3\n[\s\S]*?\1 = \3 \+ \2\nend\nreturn \1\b/);
  }
});
