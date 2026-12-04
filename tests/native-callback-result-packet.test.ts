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
  readFileSync(new URL("./fixtures/native-callback-result-packet/" + name, import.meta.url));
const signatures = (bytes: Uint8Array) => {
  const {module} = decodeBytecode(bytes, {opcodeEncoding: "official"});
  return module.prototypes.map(p => [
    nativeFormalTypes(p, module.typesVersion),
    Array.from(nativeUpvalueTypes(p, module.typesVersion) ?? []),
  ]);
};

it.each(["array", "inspect", "distinct"].flatMap(name =>
  ["O2g1+t1+y1", "O2g2+t1+y1"].map(profile => [name, profile] as const),
))("reuses a native callback packet and leaves debug-visible calls intact (%s %s)", (name, profile) => {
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
  if (name === "array") {
    expect(decoded.source.match(/= collect\(\w+\)/g)).toHaveLength(2);
    expect(disabled.source.match(/:gsub\(/g)).toHaveLength(3);
  } else if (name === "distinct") {
    expect(decoded.source.match(/= collect\(\w+\)/g)).toHaveLength(1);
    expect(decoded.source.match(/:gsub\(/g)).toHaveLength(2);
    expect(decoded.source).toContain('(%d+)');
  } else {
    expect(decoded.source.match(/:gsub\(/g)).toHaveLength(3);
    expect(decoded.source).not.toMatch(/= collect\(/);
  }
  const native = process.env.LUVEX_NATIVE_LUAU, rosetta = process.env.LUVEX_NATIVE_ROSETTA;
  if (!native && !rosetta) return;
  const dir = mkdtempSync(join(tmpdir(), "luvex-native-callback-packet-"));
  try {
    const original = join(dir, "original.luau"), rebuilt = join(dir, "rebuilt.luau");
    writeFileSync(original, fixture(name + ".luau"));
    writeFileSync(rebuilt, decoded.source);
    if (native) {
      const actual = execFileSync(native, [rebuilt]);
      expect(actual).toEqual(execFileSync(native, [original]));
      expect(actual.toString().trimEnd().split("\n").slice(-3)).toEqual(name === "distinct"
        ? ["hello,world:23", ":123", ":"]
        : ["hello,world:other+sequence", ":abc+def", ":xyz"]);
    }
    if (rosetta) {
      const byte = join(dir, "rebuilt.luauc");
      execFileSync(rosetta, ["compile", rebuilt, "--profile", profile, "--output", byte]);
      if (name !== "inspect") expect(signatures(readFileSync(byte))).toEqual(signatures(input));
    }
  } finally {
    rmSync(dir, {force: true, recursive: true});
  }
});
