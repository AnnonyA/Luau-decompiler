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
  readFileSync(new URL("./fixtures/native-shared-closure-factory/" + name, import.meta.url));
const signatures = (bytes: Uint8Array) => {
  const {module} = decodeBytecode(bytes, {opcodeEncoding: "official"});
  return module.prototypes.map(p => [
    nativeFormalTypes(p, module.typesVersion),
    Array.from(nativeUpvalueTypes(p, module.typesVersion) ?? []),
  ]);
};

it.each(["pairs", "assertion"].flatMap(name =>
  ["O2g1+t1+y1", "O2g2+t1+y1"].map(profile => [name, profile] as const),
))("recovers shared native workers without changing cells or assertion order (%s %s)", (name, profile) => {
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
  if (name === "pairs") {
    expect(decoded.source.match(/= wrap\(\w+\)/g)).toHaveLength(2);
    expect(disabled.source).not.toMatch(/= wrap\(\w+\)/);
    expect(decoded.source.match(/debug\.info\(/g)).toHaveLength(2);
  } else {
    expect(decoded.source.match(/= errorHandler\(\w+\)/g)).toHaveLength(1);
    expect(disabled.source).not.toMatch(/= errorHandler\(\w+\)/);
    expect(decoded.source).toContain('"different check"');
  }
  const native = process.env.LUVEX_NATIVE_LUAU, rosetta = process.env.LUVEX_NATIVE_ROSETTA;
  if (!native && !rosetta) return;
  const dir = mkdtempSync(join(tmpdir(), "luvex-native-shared-factory-"));
  try {
    const original = join(dir, "original.luau"), rebuilt = join(dir, "rebuilt.luau");
    writeFileSync(original, fixture(name + ".luau"));
    writeFileSync(rebuilt, decoded.source);
    if (native) {
      const actual = execFileSync(native, [rebuilt]);
      expect(actual).toEqual(execFileSync(native, [original]));
      const rows = actual.toString().trimEnd().split("\n");
      if (name === "pairs") {
        expect(rows).toEqual([
          "7\t11\t0\ttrue\tfirst\tnil\tlast\tnil",
          "7\t12\t0\ttrue\tsecond\tnil\tlast\tnil",
          "7\t21\t0\ttrue\tthird\tnil\tlast\tnil",
          "7\t13\t0\ttrue\tfourth\tnil\tlast\tnil",
        ]);
      } else expect(rows).toEqual(["true\t1\tnil\t3", "false\ty:wrong", "false\tz:distinct"]);
    }
    if (rosetta) {
      const byte = join(dir, "rebuilt.luauc");
      execFileSync(rosetta, ["compile", rebuilt, "--profile", profile, "--output", byte]);
      expect(signatures(readFileSync(byte))).toEqual(signatures(input));
    }
  } finally {
    rmSync(dir, {force: true, recursive: true});
  }
});
