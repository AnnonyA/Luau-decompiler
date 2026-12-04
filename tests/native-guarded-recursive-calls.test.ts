import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect, it} from "vitest";
import {decompile} from "../src/decompile.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {nativeFormalTypes, nativeUpvalueTypes} from "../src/reconstruct/NativeFormalTypes.js";

const fixture = (name: string) =>
  readFileSync(new URL("./fixtures/native-guarded-recursive-calls/" + name, import.meta.url));
const signatures = (bytes: Uint8Array) => {
  const {module} = decodeBytecode(bytes, {opcodeEncoding: "official"});
  return module.prototypes.map(p => [
    nativeFormalTypes(p, module.typesVersion),
    Array.from(nativeUpvalueTypes(p, module.typesVersion) ?? []),
  ]);
};

it.each(["arrays", "inspect"].flatMap(name =>
  ["O2g1+t1+y1", "O2g2+t1+y1"].map(profile => [name, profile] as const),
))("uses proved recursive wrappers only with their native arguments (%s %s)", (name, profile) => {
  const artifact = name + "-" + profile + ".luauc";
  const input = fixture(artifact);
  expect(fixture("sha256.txt").toString()).toContain(
    createHash("sha256").update(input).digest("hex") + "  " + artifact,
  );
  const decoded = decompile(input, {opcodeEncoding: "official"});
  const disabled = decompile(input, {opcodeEncoding: "official", recoverInlinedFunctions: false});
  if (!decoded.ok) throw Error(decoded.error);
  if (!disabled.ok) throw Error(disabled.error);
  expect(decoded.validation).toEqual([]);
  if (name === "arrays") {
    expect(decoded.source).toMatch(/= Copy\(\w+, true\)/);
    expect(decoded.source).not.toMatch(/= Copy\(\w+, false\)/);
    expect(disabled.source).not.toMatch(/= Copy\(\w+, true\)/);
    if (profile.startsWith("O2g1")) expect(decoded.source).toMatch(/return \(Flatten\(\w+\)\)/);
  } else {
    expect(decoded.source).not.toMatch(/= Copy\(\w+, true\)/);
    expect(decoded.source).not.toMatch(/return \(Flatten\(\w+\)\)/);
  }
  const native = process.env.LUVEX_NATIVE_LUAU, rosetta = process.env.LUVEX_NATIVE_ROSETTA;
  if (!native && !rosetta) return;
  const dir = mkdtempSync(join(tmpdir(), "luvex-native-recursive-wrapper-"));
  try {
    const original = join(dir, "original.luau"), rebuilt = join(dir, "rebuilt.luau");
    writeFileSync(original, fixture(name + ".luau"));
    writeFileSync(rebuilt, decoded.source);
    if (native) {
      const actual = execFileSync(native, [rebuilt]);
      expect(actual).toEqual(execFileSync(native, [original]));
      expect(actual.toString().trimEnd().split("\n").slice(-2)).toEqual([
        "3\t99\ttrue", "4,14,5,15",
      ]);
    }
    if (rosetta) {
      const byte = join(dir, "rebuilt.luauc");
      execFileSync(rosetta, ["compile", rebuilt, "--profile", profile, "--output", byte]);
      if (name === "arrays" && profile.startsWith("O2g1"))
        expect(signatures(readFileSync(byte))).toEqual(signatures(input));
    }
  } finally {
    rmSync(dir, {force: true, recursive: true});
  }
});
