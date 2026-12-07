import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { abc, ad, CaptureType, Opcode, proto, sourceOf } from "./helpers.ts";

function factory(firstFactor: number) {
  const update = proto({numParams: 1, numUpvalues: 1, instructions: [
    ad(Opcode.JUMPIFNOT, 0, 5),
    ad(Opcode.LOADN, 5, 9),
    abc(Opcode.GETUPVAL, 3, 0), ad(Opcode.LOADN, 4, firstFactor), abc(Opcode.MUL, 3, 3, 4),
    ad(Opcode.JUMP, 0, 4),
    ad(Opcode.LOADN, 5, 10),
    abc(Opcode.GETUPVAL, 3, 0), ad(Opcode.LOADN, 4, 43), abc(Opcode.MUL, 3, 3, 4),
    ad(Opcode.LOADN, 4, 257), abc(Opcode.MOD, 3, 3, 4), abc(Opcode.SETUPVAL, 3, 0),
    ad(Opcode.LOADN, 4, 1), ad(Opcode.JUMPIFNOTEQ, 3, 2), 4,
    ad(Opcode.JUMPBACK, 0, -10),
    abc(Opcode.MOVE, 4, 5), abc(Opcode.RETURN, 3, 3),
  ]});
  const outer = proto({numParams: 1, children: [update], instructions: [
    ad(Opcode.NEWCLOSURE, 1, 0), abc(Opcode.CAPTURE, CaptureType.REF, 0), abc(Opcode.RETURN, 1, 2),
  ]});
  return proto({children: [outer], instructions: [ad(Opcode.NEWCLOSURE, 0, 0), abc(Opcode.RETURN, 0, 2)]});
}

function observe(firstFactor: number, lines: string): string | undefined {
  const source = sourceOf(factory(firstFactor));
  const vm = process.env.LUVEX_NATIVE_LUAU;
  if (!vm) return;
  const dir = mkdtempSync(join(tmpdir(), "luvex-repeat-update-"));
  try {
    const path = join(dir, "repeat.luau");
    writeFileSync(path, `local make=(function()
${source}
end)()
${lines}
`);
    return execFileSync(vm, [path], {encoding: "utf8", timeout: 5000});
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

it("repeats a captured update after either copied entry without repeating setup", () => {
  const result = observe(43, "print(make(6)(true))\nprint(make(6)(false))\nprint(make(5)(true))");
  if (result !== undefined) expect(result).toBe("43\t9\n43\t10\n215\t9\n");
});

it("retains distinct operations in the entry lanes", () => {
  const result = observe(2, "print(make(6)(true))\nprint(make(5)(false))");
  if (result !== undefined) expect(result).toBe("12\t9\n215\t10\n");
});
