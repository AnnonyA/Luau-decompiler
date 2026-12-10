import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { shareDirectOpenCallArms, shareIdenticalNumericFastPrelude } from "../src/decode/OpenCallContinuations.ts";
import { decompile } from "../src/decompile.ts";
import { encodeE } from "../src/decode/Opcode.ts";
import { abc, ad, decode, importConst, Opcode as op, proto, strings } from "./helpers.ts";

function input(p: Parameters<typeof proto>[0]) {
  const { module } = decode(proto(p));
  return module.prototypes[module.mainProtoId]!;
}

it.each(["same", "different producer", "closed consumer", "foreign entry", "poll"] as const)(
  "shares only identical open producers reaching the same open consumer (%s)", variant => {
    const bytes = input({ maxStackSize: 10, numParams: 4, instructions: [
      variant === "foreign entry" ? ad(op.JUMPIF, 0, 3) : abc(op.NOP, 0, 0, 0),
      ad(op.JUMPIFNOT, 0, 2),
      abc(op.CALL, 3, 1, 0),
      variant === "poll" ? encodeE(op.JUMPX, 1) : ad(op.JUMP, 0, 1),
      abc(op.CALL, variant === "different producer" ? 4 : 3, 1, 0),
      abc(op.CALL, 1, variant === "closed consumer" ? 3 : 0, 1),
      abc(op.RETURN, 0, 1, 0),
    ] });
    const result = shareDirectOpenCallArms(bytes);
    if (variant !== "same") { expect(result).toBe(bytes); return; }
    expect(result.instructions[1]?.jumpTarget).toBe(4);
    expect(result.instructions[1]?.opcode).toBe(op.JUMP);
    expect([...result.code.slice(2)]).toEqual([...bytes.code.slice(2)]);
  },
);

it.each(["same", "foreign entry", "different lookup", "open fallback", "poll"] as const)(
  "shares a numeric prelude without erasing its native fallback (%s)", variant => {
    function lane(right: boolean) {
      return [
        abc(op.GETUPVAL, 10, 0, 0), abc(op.GETTABLEN, 9, 10, 0), abc(op.LOADB, 11, 0, 0),
        abc(op.FASTCALL1, 48, 9, 2),
        ad(op.GETIMPORT, 8, right && variant === "different lookup" ? 3 : 2),
        right && variant === "different lookup" ? 0x40100000 : 0x40000000,
        abc(op.CALL, 8, 2, variant === "open fallback" ? 0 : 2),
        abc(op.NOP, 0, 0, 0),
      ];
    }
    const bytes = input({ maxStackSize: 12, numParams: 3, numUpvalues: 1,
      constants: [...strings("first", "other"), importConst(["first"]), importConst(["other"])], instructions: [
        ad(op.FORNPREP, 2, 20), ad(op.JUMPIFNOT, 0, 9),
        ...lane(false), variant === "poll" ? encodeE(op.JUMPX, 9) : ad(op.JUMP, 0, 9),
        ...lane(true), abc(op.NOP, 0, 0, 0),
        ad(op.FORNLOOP, 2, -10),
        variant === "foreign entry" ? ad(op.JUMPIF, 0, -10) : abc(op.RETURN, 0, 1, 0),
      ] });
    const result = shareIdenticalNumericFastPrelude(bytes);
    if (variant !== "same") { expect(result).toBe(bytes); return; }
    expect(result.instructions[1]?.jumpTarget).toBe(11);
    expect(result.instructions[1]?.opcode).toBe(op.JUMP);
    expect([...result.code.slice(2)]).toEqual([...bytes.code.slice(2)]);
  },
);

it("preserves every frozen continuation observation and its exact result arity", () => {
  const file = (name: string) => readFileSync(new URL("./fixtures/open-call-continuations/" + name, import.meta.url));
  const bytes = file("continuation.luauc");
  expect(createHash("sha256").update(bytes).digest("hex")).toBe("59abde89ed0cd6fbd7445abf59445f4b32788628cfd56315dffb0523d7bfd1ff");
  const expectOutput = file("expected-observations.txt").toString();
  expect(expectOutput.trim().split("\n")).toHaveLength(72);
  expect(expectOutput).toContain("L35\t5\n");
  expect(expectOutput).toContain("L42\t2\n");
  const result = decompile(bytes, { opcodeEncoding: "official" });
  if (!result.ok) throw Error(result.error);
  const vm = process.env.LUVEX_NATIVE_LUAU;
  if (!vm) return;
  const dir = mkdtempSync(join(tmpdir(), "luvex-open-continuations-"));
  try {
    const path = join(dir, "decompiled.luau");
    writeFileSync(path, 'function out(label, ...) print(label, select("#", ...)) end\n' + result.source);
    expect(execFileSync(vm, ["-O0", path], { encoding: "utf8", timeout: 10000 })).toBe(expectOutput);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
