import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { shareCopiedSingletonTripEntry } from "../src/decode/PeeledTableTripEntry.ts";
import { decompile } from "../src/decompile.ts";
import { encodeE } from "../src/decode/Opcode.ts";
import { abc, ad, decode, Opcode as op, proto, strings } from "./helpers.ts";

it.each(["same", "different literal", "scratch used", "poll"] as const)(
  "shares an iterator entry only if its extra scratch copy is dead (%s)", variant => {
    const { module } = decode(proto({ maxStackSize: 16, numParams: 2, constants: strings("first", "different"),
      instructions: [
        ad(op.FORNPREP, 2, 20), ad(op.JUMPIF, 0, 8),
        abc(op.NEWTABLE, 5), 1, abc(op.MOVE, 15, 1), ad(op.LOADK, 8, 0),
        abc(op.SETLIST, 5, 8, 2), 1, abc(op.LOADNIL, 6),
        variant === "poll" ? encodeE(op.JUMPX, 6) : ad(op.JUMP, 0, 6),
        abc(op.NEWTABLE, 5), 1, ad(op.LOADK, 8, variant === "different literal" ? 1 : 0),
        abc(op.SETLIST, 5, 8, 2), 1, abc(op.LOADNIL, 6),
        abc(op.LOADNIL, 7), ad(op.FORGPREP, 5, 0),
        ad(op.FORGLOOP, 5, -1), 2, ad(op.FORNLOOP, 2, -11),
        abc(op.RETURN, variant === "scratch used" ? 15 : 0, 2),
      ] }));
    const input = module.prototypes[module.mainProtoId]!;
    const output = shareCopiedSingletonTripEntry(input);
    if (variant !== "same") { expect(output).toBe(input); return; }
    expect(output.instructions[1]).toMatchObject({ opcode: op.JUMP, jumpTarget: 10 });
    expect([...output.code.slice(2)]).toEqual([...input.code.slice(2)]);
  });

it("retains the terminal observation after both physical iterator steps", () => {
  const file = (name: string) => readFileSync(new URL("./fixtures/singleton-list-tail/" + name, import.meta.url));
  const bytes = file("copy.luauc"), rows = file("expected.txt").toString();
  expect(createHash("sha256").update(bytes).digest("hex")).toBe("689febe944fba0630228ce07e9288a057af195f0398ce1492cb17507bb88c168");
  expect(rows.trim().split("\n")).toHaveLength(8);
  expect(rows).toContain("L9\t3\n");
  const result = decompile(bytes, { opcodeEncoding: "official" });
  if (!result.ok) throw Error(result.error);
  const vm = process.env.LUVEX_NATIVE_LUAU;
  if (!vm) return;
  const dir = mkdtempSync(join(tmpdir(), "luvex-singleton-list-"));
  try {
    const path = join(dir, "decompiled.luau");
    writeFileSync(path, 'function out(label, ...) print(label, select("#", ...)) end\n' + result.source);
    expect(execFileSync(vm, ["-O0", path], { encoding: "utf8", timeout: 10000 })).toBe(rows);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
