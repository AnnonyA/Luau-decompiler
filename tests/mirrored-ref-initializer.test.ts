import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { shareMirroredRefInitializer } from "../src/decode/MirroredRefInitializer.ts";
import { decompile } from "../src/decompile.ts";
import { abc, ad, CaptureType, decode, Opcode as O, proto } from "./helpers.ts";

it.each(["identical", "different guard", "different initial value", "different capture", "foreign entry"] as const)(
  "rejoins two private initializer gates while retaining the outer scratch write: %s", mode => {
    const child = proto({numUpvalues:1,instructions:[abc(O.GETUPVAL,0,0,0),abc(O.RETURN,0,2,0)]});
    const {module} = decode(proto({numParams:2, children:[child], constants:[{kind:"nil"},{kind:"number",value:7}], instructions:[
      ad(O.JUMPIFNOT, 0, 10),                         // 0 -> 11
      ad(O.LOADK, 4, 0),                              // 1
      ad(O.JUMPIFNOT, 0, 4),                          // 2 -> 7
      abc(O.MOVE, 2, 4, 0),                           // 3
      ad(O.NEWCLOSURE, 3, 0),                         // 4
      abc(O.CAPTURE, CaptureType.REF, 2, 0),           // 5
      ad(O.JUMP, 0, 6),                               // 6 -> 13
      ad(O.LOADK, 2, mode === "different initial value" ? 1 : 0), // 7
      ad(O.NEWCLOSURE, 3, 0),                         // 8
      abc(O.CAPTURE, CaptureType.REF, mode === "different capture" ? 1 : 2, 0), // 9
      ad(O.JUMP, 0, 2),                               // 10 -> 13
      ad(O.JUMPIFNOT, mode === "different guard" ? 1 : 0, -5), // 11 -> 7
      ad(O.JUMP, 0, -10),                             // 12 -> 3
      abc(O.RETURN, 3, 2, 0),                         // 13
      ...(mode === "foreign entry" ? [ad(O.JUMP,0,-4)] : []), // 14 -> 11
    ]}));
    const before=module.prototypes[module.mainProtoId]!;
    const after=shareMirroredRefInitializer(before);
    if (mode !== "identical") expect(after).toBe(before);
    else {
      expect(after.instructions[0]?.rawWord).toBe(before.instructions[0]?.rawWord);
      expect(after.instructions[1]?.rawWord).toBe(before.instructions[1]?.rawWord);
      expect(after.instructions[2]?.opcode).toBe(O.JUMP);
      expect(after.instructions[2]?.jumpTarget).toBe(7);
      expect(after.instructions[11]?.opcode).toBe(O.JUMP);
      expect(after.instructions[11]?.jumpTarget).toBe(7);
    }
  });

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("keeps the recursive capture bound to its later memoized function", () => {
  const fixture = new URL("./fixtures/mirrored-ref-initializer/", import.meta.url);
  const bytes = readFileSync(new URL("closures.luauc", fixture));
  const expected = readFileSync(new URL("closures.stdout", fixture));
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    "af5e58310b9ddb60cf10785540f2b7c6d0c172a1b5202d665b163efd22514280");
  const result = decompile(bytes);
  if (!result.ok) throw new Error(result.error);
  const folder = mkdtempSync(join(tmpdir(), "luvex-ref-initializer-"));
  try {
    const path = join(folder, "rebuilt.luau");
    writeFileSync(path, result.source);
    expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!, [path], { timeout: 10000 })).toEqual(expected);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
