import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.ts";
import { joinIndexSnapshotTrip } from "../src/decode/SnapshotTripSelector.ts";
import { encodeE } from "../src/decode/Opcode.ts";
import { abc, ad, CaptureType, decode, Opcode as O, proto } from "./helpers.ts";

it.each(["exact pair", "different poll", "different closure", "unproven truth", "foreign entry"] as const)(
  "shares only an equivalent native index snapshot: %s", variant => {
    const child = () => proto({ numUpvalues: 1, instructions: [abc(O.RETURN, 0, 1)] });
    const { module } = decode(proto({
      numParams: 1, children: [child(), child()],
      instructions: [
        ad(O.LOADN, 1, 2), ad(O.LOADN, 2, 1), ad(O.LOADN, 3, 1),
        ad(O.FORNPREP, 1, 12), ad(O.JUMPIF, 0, 5), // 3 -> 16, 4 -> 10
        ad(O.JUMPIFNOT, 3, 0), ad(O.NEWCLOSURE, 5, 0), abc(O.CAPTURE, CaptureType.VAL, 3),
        variant === "different poll" ? encodeE(O.JUMPX, 6) : ad(O.JUMP, 0, 6), abc(O.NOP),
        ad(O.JUMPIFNOT, variant === "unproven truth" ? 4 : 3, -5),
        ad(O.NEWCLOSURE, 5, variant === "different closure" ? 1 : 0),
        abc(O.CAPTURE, CaptureType.VAL, 3), abc(O.NOP), abc(O.NOP),
        ad(O.FORNLOOP, 1, -6), abc(O.RETURN, 0, 1),
        ...(variant === "foreign entry" ? [ad(O.JUMP, 0, -14)] : []),
      ],
    }));
    const before = module.prototypes[module.mainProtoId]!;
    const after = joinIndexSnapshotTrip(before, module.prototypes);
    if (variant !== "exact pair") { expect(after).toBe(before); return; }
    expect(after.instructions.find(i => i.pc === 4)).toMatchObject({ opcode: O.JUMP, jumpTarget: 10 });
    expect([...after.code.slice(5)]).toEqual([...before.code.slice(5)]);
  },
);

it.skipIf(!process.env.LUVEX_NATIVE_LUAU).each([
  ["o0", "2b6c391718e4c4bc0b57bd370a47c51e6f64bbcc11a55a942beddb6dfda741dd"],
  ["o2", "5578c37df434657979d25c21c494f1a2b9f5373159d02e461a3250248b83b1a7"],
])("keeps the native snapshot-loop continuation in %s", (profile, sha) => {
  const input = readFileSync(new URL(`./fixtures/index-snapshot-trip/${profile}.luauc`, import.meta.url));
  expect(createHash("sha256").update(input).digest("hex")).toBe(sha);
  const result = decompile(input);
  if (!result.ok) throw Error(result.error);
  const dir = mkdtempSync(join(tmpdir(), "luvx-index-snapshot-"));
  try {
    const file = join(dir, "output.luau");
    writeFileSync(file, "function out(label, ...) print(label) end\n" + result.source);
    const lines = execFileSync(process.env.LUVEX_NATIVE_LUAU!, [file], {encoding:"utf8",timeout:5000}).trim().split("\n");
    expect(lines).toHaveLength(35);
    expect(lines.slice(-8)).toEqual(["L22","L23","L24","L25","L26","L27","L28","L29"]);
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
});
