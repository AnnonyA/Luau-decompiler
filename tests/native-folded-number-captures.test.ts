import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect, it} from "vitest";
import {decompile} from "../src/decompile.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {nativeUpvalueTypes} from "../src/reconstruct/NativeFormalTypes.js";

const read = (name: string) => readFileSync(new URL("./fixtures/native-folded-number-captures/" + name, import.meta.url));
it.each([
  ["entry", "O1g2+t1+y1", true],
  ["entry", "O2g2+t1+y1", true],
  ["entry", "O1g1+t1+y1", false],
  ["ambiguous", "O1g2+t1+y1", false],
  ["ambiguous", "O2g2+t1+y1", false],
  ["no-capture", "O1g2+t1+y1", false],
  ["no-capture", "O2g2+t1+y1", false],
] as const)("restores a unique optimized native lexical capture (%s %s)", (fixture, profile, expected) => {
  const file = fixture + "-" + profile + ".luauc", input = read(file);
  expect(createHash("sha256").update(input).digest("hex")).toBe(
    read("sha256.txt").toString().split("\n").find(line => line.endsWith("  " + file))?.split(" ")[0]);
  const out = decompile(input, {opcodeEncoding:"official"});
  if (!out.ok) throw Error(out.error);
  expect(out.validation).toEqual([]);
  expect(/\bthen RUN else\b/.test(out.source)).toBe(expected);
  expect(out.source).not.toContain("RUN = nil");
  const native = process.env.LUVEX_NATIVE_LUAU, compiler = process.env.LUVEX_NATIVE_LUAU_COMPILE;
  const rosetta = process.env.LUVEX_NATIVE_ROSETTA;
  if (!native && !compiler && !rosetta) return;
  const dir = mkdtempSync(join(tmpdir(), "luvex-folded-number-capture-"));
  try {
    const originalPath = join(dir, "original.luau"), outputPath = join(dir, "output.luau");
    writeFileSync(originalPath, read(fixture + ".luau"));
    writeFileSync(outputPath, out.source);
    if (native) expect(execFileSync(native, [outputPath])).toEqual(execFileSync(native, [originalPath]));
    if ((rosetta || compiler) && expected) {
      const signature = (bytes: Uint8Array) => {
        const {module} = decodeBytecode(bytes, {opcodeEncoding:"official"});
        const fn = module.prototypes.find(proto => proto.debugName === "setSpeed");
        if (!fn) throw Error("missing setSpeed prototype");
        return [fn.upvalueNames, Array.from(nativeUpvalueTypes(fn, module.typesVersion) ?? [])];
      };
      if (rosetta) {
        const rebuilt = join(dir, "rebuilt.luauc");
        execFileSync(rosetta, ["compile", outputPath, "--profile", profile, "--output", rebuilt]);
        expect(signature(readFileSync(rebuilt))).toEqual(signature(input));
      }
      if (compiler) {
        const compile = (file: string) => execFileSync(compiler, ["--binary", "-" + profile.slice(0,2), "-g2", "-t1", file]);
        // Luau versions differ on whether this optimized-away use keeps
        // a debug slot. Compare both sources in the installed compiler.
        expect(signature(compile(outputPath))).toEqual(signature(compile(originalPath)));
      }
    }
  } finally { rmSync(dir, {recursive:true, force:true}); }
});
