import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { shareMirroredNilCounterEntry } from "../src/decode/MirroredNilCounterEntries.ts";
import { decompile } from "../src/decompile.ts";
import { abc, ad, decode, Opcode as O, proto } from "./helpers.ts";

it.each(["equivalent", "different increment", "different nil exit", "extra observable call"] as const)(
  "joins matching nil-tested counter adapters: %s", variant => {
    const { module } = decode(proto({ numParams: 3, maxStackSize: 8, instructions: [
      ad(O.JUMPIF, 0, 17),                             // 0 -> 18
      ad(O.LOADN, 4, 1),                              // 1
      abc(O.ADD, 2, 2, 4),                            // 2
      abc(O.GETTABLE, 5, 1, 2),                       // 3
      abc(O.LOADNIL, 4, 0, 0),                        // 4
      ad(O.JUMPIFEQ, 5, 15), 4,                       // 5 -> 21
      ad(O.LOADN, 6, 0),                              // 7
      ad(O.JUMPIFLT, 5, 12), 6,                       // 8 -> 21
      ad(O.LOADN, 4, 1),                              // 10
      abc(O.ADD, 2, 2, 4),                            // 11
      abc(O.GETTABLE, 5, 1, 2),                       // 12
      abc(O.LOADNIL, 4, 0, 0),                        // 13
      ad(O.JUMPIFEQ, 5, variant === "different nil exit" ? 7 : 6), 4, // 14 -> 21
      ad(O.LOADN, 6, 0),                              // 16
      ad(O.JUMP, 0, -10),                             // 17 -> 8
      ad(O.LOADN, 4, variant === "different increment" ? 2 : 1), // 18
      abc(O.ADD, 2, 2, 4),                            // 19
      variant === "extra observable call" ? abc(O.CALL, 7, 1, 1) : ad(O.JUMP, 0, -9), // 20 -> 12
      abc(O.RETURN, 2, 2, 0),                         // 21
      abc(O.RETURN, 1, 2, 0),                         // 22
    ] }));
    const before = module.prototypes[module.mainProtoId]!;
    const after = shareMirroredNilCounterEntry(before);
    if (variant !== "equivalent") expect(after).toBe(before);
    else {
      expect(after.instructions[0]?.opcode).toBe(O.JUMP);
      expect(after.instructions[0]?.jumpTarget).toBe(18);
      expect(after.code.slice(1)).toEqual(before.code.slice(1));
    }
  });

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("restores the entire native lookup loop from the frozen bytecode", () => {
  const fixture = new URL("./fixtures/mirrored-nil-counter/", import.meta.url);
  const bytes = readFileSync(new URL("scopes.luauc", fixture));
  const expected = Buffer.from(readFileSync(new URL("scopes.stdout.hex", fixture), "utf8").trim(), "hex");
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    "a5db5aa038e6c97ef6a8121292d39d223fc8a7b9bf4bc0746df4b7a38975db35");
  const result = decompile(bytes);
  if (!result.ok) throw new Error(result.error);
  const folder = mkdtempSync(join(tmpdir(), "luvex-mirrored-nil-counter-"));
  try {
    const path = join(folder, "rebuilt.luau");
    writeFileSync(path, result.source);
    expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!, [path], { timeout: 10000 })).toEqual(expected);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
