import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { shareOpenProducerBeforeNamecall } from "../src/decode/OpenCallContinuations.ts";
import { encodeE } from "../src/decode/Opcode.ts";
import { abc, ad, decode, Opcode as op, proto, sourceOf, strings } from "./helpers.ts";

it.each(["ordinary", "other producer", "closed consumer", "poll", "interior target"] as const)(
  "keeps a method packet and its open producer intact (%s)", variant => {
    const { module } = decode(proto({ maxStackSize: 8, numParams: 4, constants: strings("format"), instructions: [
      variant === "interior target" ? ad(op.JUMPIF, 0, 5) : abc(op.NOP, 0),
      ad(op.JUMPIFNOT, 0, 3),
      abc(op.MOVE, 6, 1),
      abc(op.CALL, 6, 1, 0),
      variant === "poll" ? encodeE(op.JUMPX, 2) : ad(op.JUMP, 0, 2),
      abc(op.MOVE, 6, 2),
      abc(op.CALL, 6, variant === "other producer" ? 2 : 1, 0),
      abc(op.NAMECALL, 4, 3), 0,
      abc(op.CALL, 4, variant === "closed consumer" ? 3 : 0, 0),
      abc(op.RETURN, 4, 0),
    ] }));
    const input = module.prototypes[module.mainProtoId]!;
    const output = shareOpenProducerBeforeNamecall(input);
    if (variant !== "ordinary") { expect(output).toBe(input); return; }
    expect(output.instructions[3]).toMatchObject({ opcode: op.JUMP, jumpTarget: 6 });
    expect([...output.code.slice(4)]).toEqual([...input.code.slice(4)]);
    expect([...output.code.slice(0, 3)]).toEqual([...input.code.slice(0, 3)]);
  },
);

it("preserves both receiver traces, including all open results and trailing nils", () => {
  const source = sourceOf(proto({ maxStackSize: 10,
    constants: strings("flag", "receiver", "left", "right", "method"),
    instructions: [
      abc(op.GETGLOBAL, 0), 0, abc(op.GETGLOBAL, 3), 1,
      ad(op.JUMPIFNOT, 0, 4),
      abc(op.GETGLOBAL, 6), 2, abc(op.CALL, 6, 1, 0), ad(op.JUMP, 0, 3),
      abc(op.GETGLOBAL, 6), 3, abc(op.CALL, 6, 1, 0),
      abc(op.NAMECALL, 4, 3), 4, abc(op.CALL, 4, 0, 0), abc(op.RETURN, 4, 0),
    ],
  }));
  const vm = process.env.LUVEX_NATIVE_LUAU;
  if (!vm) return;
  const dir = mkdtempSync(join(tmpdir(), "luvex-method-producer-"));
  try {
    const path = join(dir, "method.luau");
    writeFileSync(path, `local trace = {}
function left()
  table.insert(trace, "left")
  return 10, nil, nil
end
function right()
  table.insert(trace, "right")
  return 20, 21, nil
end
receiver = setmetatable({}, {__index = function(self, key)
  table.insert(trace, key)
  return function(actual, ...)
    assert(actual == self)
    print(table.concat(trace, ","), select("#", ...), ...)
  end
end})
local function reconstructed()
${source}
end
flag = true
reconstructed()
table.clear(trace)
flag = false
reconstructed()
`);
    expect(execFileSync(vm, ["-O0", path], { encoding: "utf8", timeout: 5000 }))
      .toBe("left,method\t3\t10\tnil\tnil\nright,method\t3\t20\t21\tnil\n");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
