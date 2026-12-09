import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.ts";
import { abc, ad, CaptureType, compile, Opcode, proto } from "./helpers.ts";

it.each([
  [0, false], [2, false], [0, true], [2, true],
] as const)("keeps the return arity across a terminal capture close (B=%i, shared=%s)", (arity, sharedClose) => {
  // Each branch invokes a different callback with a closure over the same
  // mutable cell, then closes the cell and forwards the terminal result.
  const body = proto({
    numParams: 4,
    maxStackSize: 8,
    children: [proto({ numUpvalues: 1, numParams: 1, instructions: [
      abc(Opcode.GETUPVAL, 1, 0), abc(Opcode.SETUPVAL, 0, 0), abc(Opcode.RETURN, 1, 2),
    ] })],
    instructions: [
      ad(Opcode.NEWCLOSURE, 4, 0), abc(Opcode.CAPTURE, CaptureType.REF, 3),
      ad(Opcode.JUMPIFNOT, 0, 5),
      abc(Opcode.MOVE, 5, 1), abc(Opcode.MOVE, 6, 4), abc(Opcode.CALL, 5, 2, arity),
      sharedClose ? abc(Opcode.NOP) : abc(Opcode.CLOSEUPVALS, 3), ad(Opcode.JUMP, 0, sharedClose ? 3 : 4),
      abc(Opcode.MOVE, 5, 2), abc(Opcode.MOVE, 6, 4), abc(Opcode.CALL, 5, 2, arity),
      abc(Opcode.CLOSEUPVALS, 3), abc(Opcode.RETURN, 5, arity),
    ],
  });
  const bytes = compile(proto({
    children: [body],
    instructions: [ad(Opcode.NEWCLOSURE, 0, 0), abc(Opcode.RETURN, 0, 2)],
  }));
  const out = decompile(bytes, { opcodeEncoding: "official" });
  if (!out.ok) throw new Error(out.error);
  expect(out.validation).toEqual([]);
  const vm = process.env.LUVEX_NATIVE_LUAU;
  if (!vm) {
    if (arity === 0) expect(out.source.match(/return \w+\(\w+\)/g) ?? []).toHaveLength(2);
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "luvex-terminal-close-"));
  try {
    const file = join(dir, "harness.luau");
    writeFileSync(file, `
local run = (function()
${out.source}
end)()
local saved
local empty = function(cell) saved = cell; print(cell(17)) end
local many = function(cell) saved = cell; print(cell(23)); return nil, "middle", nil end
for _, flag in ipairs({true, false}) do
    local r = table.pack(run(flag, empty, many, 0))
    print(r.n, r[1], r[2], r[3], saved(42))
end
`);
    expect(execFileSync(vm, [file], {encoding: "utf8", timeout: 5000})).toBe(arity === 0
      ? "0\n0\tnil\tnil\tnil\t17\n0\n3\tnil\tmiddle\tnil\t23\n"
      : "0\n1\tnil\tnil\tnil\t17\n0\n1\tnil\tnil\tnil\t23\n");
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
