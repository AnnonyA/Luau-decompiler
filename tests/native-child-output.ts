import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WrittenPrototype } from "../src/decode/BytecodeWriter.ts";
import { abc, ad, Opcode, proto, sourceOf } from "./helpers.ts";

/** Execute the reconstructed function rather than treating a parameterized
 * fixture as Luau's parameterless main chunk. */
export function nativeChildOutput(child: WrittenPrototype, calls: string): string | undefined {
  const vm = process.env.LUVEX_NATIVE_LUAU;
  if (!vm) return;
  const rebuilt = sourceOf(proto({
    children: [child],
    instructions: [ad(Opcode.NEWCLOSURE, 0, 0), abc(Opcode.RETURN, 0, 2, 0)],
  }));
  const dir = mkdtempSync(join(tmpdir(), "luvex-native-child-"));
  try {
    const file = join(dir, "probe.luau");
    writeFileSync(file, `local run = (function()\n${rebuilt}\nend)()\n${calls}\n`);
    return execFileSync(vm, [file], { encoding: "utf8", timeout: 5000 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
