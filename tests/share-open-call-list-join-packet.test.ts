import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { abc, ad, Opcode, proto, sourceOf } from "./helpers.ts";

it("preserves zero results versus trailing nil and both branch effects", () => {
  const count = 0;
  const body = proto({numParams: 3, instructions: [
    abc(Opcode.NEWTABLE, 3), 0,
    abc(Opcode.MOVE, 4, 2), abc(Opcode.MOVE, 5, 1),
    ad(Opcode.JUMPIFNOT, 0, 4),
    ad(Opcode.LOADN, 6, 9), abc(Opcode.CALL, 5, 2, 0), abc(Opcode.CALL, 4, 0, count), ad(Opcode.JUMP, 0, 4),
    ad(Opcode.LOADN, 6, 10), abc(Opcode.CALL, 5, 2, 0), abc(Opcode.CALL, 4, 0, count), ad(Opcode.JUMP, 0, 0),
    abc(Opcode.SETLIST, 3, 4, count), 1,
    abc(Opcode.RETURN, 3, 2),
  ]});
  const source = sourceOf(proto({children: [body], instructions: [ad(Opcode.NEWCLOSURE, 0, 0), abc(Opcode.RETURN, 0, 2)]}));
  const vm = process.env.LUVEX_NATIVE_LUAU;
  if (!vm) return;
  const dir = mkdtempSync(join(tmpdir(), "luvex-open-call-join-"));
  try {
    const path = join(dir, "probe.luau");
    writeFileSync(path, `local run=(function()
${source}
end)()
local function produce(n)
  print("produce", n)
  if n == 9 then return end
  return n,nil,n+2,nil
end
local function transfer(...)
  print("transfer", select("#", ...))
  return ...
end
for _,condition in {true,false} do
  local result = run(condition, produce, transfer)
  print(result[1], result[2], result[3])
end
`);
    expect(execFileSync(vm, [path], {encoding: "utf8", timeout: 5000})).toBe(
      `produce\t9\ntransfer\t0\nnil\tnil\tnil\nproduce\t10\ntransfer\t4\n10\tnil\t12\n`,
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
