import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decompile } from "../src/decompile.ts";
import { expect, it } from "vitest";
import { joinCopiedNumericCallBody } from "../src/decode/LoopEntryGuards.ts";
import { abc, ad, decode, Opcode as O, proto, strings, importConst } from "./helpers.ts";

it.each(["equal", "different key", "different closure", "polling transfer"] as const)(
  "shares only a complete copied table/closed-function setup: %s", variant => {
    const closed = () => proto({ instructions: [abc(O.RETURN, 0, 1)] });
    const { module } = decode(proto({
      maxStackSize: 9,
      children: [closed(), closed()],
      constants: [...strings("print", "method", "other"), importConst(["print"]),
        { kind: "table", keys: [1] }, { kind: "closure", protoId: 0 }, { kind: "closure", protoId: 1 }],
      instructions: [
        ad(O.LOADN, 0, 2), ad(O.LOADN, 1, 1), ad(O.LOADN, 2, 1),
        ad(O.FORNPREP, 0, 17), ad(O.JUMPIF, 8, 7), // 3->21, 4->12
        ad(O.GETIMPORT, 3, 3), 0x40000000, ad(O.DUPTABLE, 5, 4),
        ad(O.DUPCLOSURE, 6, 5), abc(O.SETTABLEKS, 6, 5, 0), 1,
        ad(variant === "polling transfer" ? O.JUMPBACK : O.JUMP, 0, 6), // 11 -> 18
        ad(O.GETIMPORT, 3, 3), 0x40000000, ad(O.DUPTABLE, 5, 4),
        ad(O.DUPCLOSURE, 6, variant === "different closure" ? 6 : 5),
        abc(O.SETTABLEKS, 6, 5, 0), variant === "different key" ? 2 : 1,
        abc(O.MOVE, 4, 5), abc(O.CALL, 3, 2, 1),
        ad(O.FORNLOOP, 0, -9), abc(O.RETURN, 0, 1),
      ],
    }));
    const before = module.prototypes[module.mainProtoId]!;
    const after = joinCopiedNumericCallBody(before, module.prototypes);
    if (variant !== "equal") { expect(after).toBe(before); return; }
    expect(after.instructions.find(i => i.pc === 4)).toMatchObject({ opcode: O.JUMP, jumpTarget: 12 });
    expect([...after.code.slice(5)]).toEqual([...before.code.slice(5)]);
  },
);

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("reaches the same terminal error after both shadowed observations", () => {
  const input = readFileSync(new URL("./fixtures/copied-constructor-trip/shadowed.luauc", import.meta.url));
  expect(createHash("sha256").update(input).digest("hex")).toBe("3620515ecffc411f0ec5228e4da523b882013d6787f8a3510565d4575feee0a5");
  const result = decompile(input);
  if (!result.ok) throw Error(result.error);
  const dir = mkdtempSync(join(tmpdir(), "luvx-constructor-trip-"));
  try {
    const file = join(dir, "output.luau");
    writeFileSync(file, result.source);
    const run = spawnSync(process.env.LUVEX_NATIVE_LUAU!, [file], { encoding: "utf8", timeout: 5000 });
    if (run.error) throw run.error;
    const lines = run.stdout.trim().split("\n");
    expect(lines).toHaveLength(16);
    expect(lines.slice(-2)).toEqual(["shadowed\t1", "shadowed\t1"]);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("invalid argument #1 to 'insert' (table expected, got nil)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
