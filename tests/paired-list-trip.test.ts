import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.ts";
import { shareCopiedListTripEntry } from "../src/decode/PeeledTableTripEntry.ts";
import { abc, ad, decode, Opcode as O, proto } from "./helpers.ts";

it.each(["equal", "different value", "different list offset", "observable effect", "external guard entry"] as const)(
  "joins only matching first and recurrent list setups: %s", mode => {
    const { module } = decode(proto({
      constants: [{ kind: "number", value: 3 }, { kind: "number", value: 5 }, { kind: "number", value: 7 }],
      instructions: [
        ad(O.LOADN, 0, 2), ad(O.LOADN, 1, 1), ad(O.LOADN, 2, 1),
        ad(O.FORNPREP, 0, 21),   // 3 -> 25
        ad(O.JUMPIFNOT, 7, 8),   // 4 -> 13
        abc(O.NEWTABLE, 3, 0, 0), 0, // 5
        ad(O.LOADK, 6, 0), ad(O.LOADK, 7, 1),
        abc(O.SETLIST, 3, 6, 3), 1,
        abc(O.LOADNIL, 4, 0, 0),
        ad(O.JUMP, 0, 7),        // 12 -> 20
        abc(O.NEWTABLE, 3, 0, 0), 0, // 13
        mode === "observable effect" ? abc(O.CALL, 6, 1, 2) : ad(O.LOADK, 6, mode === "different value" ? 2 : 0),
        ad(O.LOADK, 7, 1),
        abc(O.SETLIST, 3, 6, 3), mode === "different list offset" ? 2 : 1,
        abc(O.LOADNIL, 4, 0, 0),
        abc(O.LOADNIL, 5, 0, 0), // 20 -> common iterator
        ad(O.FORGPREP, 3, 0),
        ad(O.FORGLOOP, 3, -1), 2,
        ad(O.FORNLOOP, 0, -12),  // 24 -> 13
        abc(O.RETURN, 0, 1, 0),
        ...(mode === "external guard entry" ? [ad(O.JUMP, 0, -23)] : []),
      ],
    }));
    const original = module.prototypes[module.mainProtoId]!;
    const result = shareCopiedListTripEntry(original);
    if (mode !== "equal") {
      expect(result).toBe(original);
      return;
    }
    expect(result.instructions.find(i => i.pc === 4)?.opcode).toBe(O.JUMP);
    expect(result.instructions.find(i => i.pc === 4)?.jumpTarget).toBe(13);
    for (const pc of [3, 21, 22, 24])
      expect(result.instructions.find(i => i.pc === pc)?.rawWord).toBe(original.instructions.find(i => i.pc === pc)?.rawWord);
  },
);

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("continues after a copied array constructor and inner iterator", () => {
  const input = readFileSync(new URL("./fixtures/paired-list-trip/tail.luauc", import.meta.url));
  expect(createHash("sha256").update(input).digest("hex")).toBe("d10276f52e558573a1bd5d4a7e5684975c1ebb48cce9651b51f19e893b86f937");
  const result = decompile(input);
  if (!result.ok) throw Error(result.error);
  const dir = mkdtempSync(join(tmpdir(), "luvx-list-trip-"));
  try {
    const f = join(dir, "control.luau");
    writeFileSync(f, "function out(label, ...) print(label) end\n" + result.source);
    const lines = execFileSync(process.env.LUVEX_NATIVE_LUAU!, [f], { encoding: "utf8", timeout: 5000 }).trim().split("\n");
    expect(lines).toHaveLength(17);
    expect(lines.slice(-2)).toEqual(["L17", "L20"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
