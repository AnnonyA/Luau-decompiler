import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.ts";
import { shareCopiedOpenCompareTrip } from "../src/decode/CopiedOpenCompareTrip.ts";
import { BuiltinFunction, encodeE } from "../src/decode/Opcode.ts";
import { abc, ad, decode, importConst, Opcode as O, proto, strings } from "./helpers.ts";

it.each(["exact pair", "different fallback", "different comparison", "polling bridge", "different exit"] as const)(
  "shares a copied native open fallback only with the same outcomes: %s", variant => {
    const packet = (second: boolean) => [
      ad(O.LOADK, 5, 0), abc(O.FASTCALL1, BuiltinFunction.SELECT_VARARG, 5, 3),
      ad(O.GETIMPORT, 4, second && variant === "different fallback" ? 5 : 2),
      second && variant === "different fallback" ? 0x40400000 : 0x40100000,
      abc(O.GETVARARGS, 6, 0, 0), abc(O.CALL, 4, 0, 2),
      abc(O.POWK, 7, 4, 3), ad(O.LOADK, 8, 3),
      ad(second && variant === "different comparison" ? O.JUMPIFNOTLT : O.JUMPIFNOTLE,
        7, second ? (variant === "different exit" ? 5 : 4) : 15), 8,
    ];
    const { module } = decode(proto({
      maxStackSize: 12, isVararg: true,
      constants: [...strings("#", "select"), importConst(["select"]),
        {kind:"number", value:2}, ...strings("other"), importConst(["other"])],
      instructions: [
        abc(O.PREPVARARGS, 0, 0, 0), ad(O.LOADN, 1, 3), ad(O.LOADN, 2, 1), ad(O.LOADN, 3, 1),
        ad(O.FORNPREP, 1, 25), ad(O.JUMPIF, 9, 11), // 4 -> 30, 5 -> 17
        ...packet(false), variant === "polling bridge" ? encodeE(O.JUMPX, 11) : ad(O.JUMP, 0, 11),
        ...packet(true), ad(O.JUMP, 0, 0), // compare at 25: continue at 28 or exit at 30
        abc(O.MOVE, 0, 7, 0), ad(O.FORNLOOP, 1, -13),
        abc(O.RETURN, 0, 1), abc(O.RETURN, 0, 1),
      ],
    }));
    const before = module.prototypes[module.mainProtoId]!;
    const after = shareCopiedOpenCompareTrip(before);
    if (variant !== "exact pair") { expect(after).toBe(before); return; }
    expect(after.instructions.find(i => i.pc === 5)).toMatchObject({opcode: O.JUMP, jumpTarget: 17});
    expect([...after.code.slice(6)]).toEqual([...before.code.slice(6)]);
  },
);

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("keeps every observation after a copied native open call", () => {
  const input = readFileSync(new URL("./fixtures/copied-open-compare-trip/open-compare.luauc", import.meta.url));
  const expected = readFileSync(new URL("./fixtures/copied-open-compare-trip/expected-labels.txt", import.meta.url), "utf8");
  expect(createHash("sha256").update(input).digest("hex")).toBe("b4b175fdc2d59e717e4b4e35eb2c0757a47f08dfc4fc5ea36072a0940c411b54");
  const result = decompile(input);
  if (!result.ok) throw Error(result.error);
  const dir = mkdtempSync(join(tmpdir(), "luvx-copied-open-compare-"));
  try {
    const file = join(dir, "output.luau");
    writeFileSync(file, "function out(label, ...) print(label) end\n" + result.source);
    expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!, [file], {encoding: "utf8", timeout: 5000})).toBe(expected);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
