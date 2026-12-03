import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect, it} from "vitest";
import {decompile, decodeOnly} from "../src/decompile.js";
import {reconstructFunction} from "../src/reconstruct/Reconstructor.js";

const read = (file: string) => readFileSync(new URL(`./fixtures/native-iterator-names/${file}`, import.meta.url));

it.each(["O0g2", "O2g2", "O2g1"])("keeps the native loop slots and inner captured shadow in %s", profile => {
  const bytes = read(profile + ".luauc");
  const hash = read("sha256.txt").toString().split("\n").find(row => row.endsWith(profile + ".luauc"))?.split(" ")[0];
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(hash);
  const result = decompile(bytes, {opcodeEncoding: "official"});
  if (!result.ok) throw Error(result.error);
  expect(result.validation).toEqual([]);
  if (profile.endsWith("g2")) {
    expect(result.source).toContain("for sourceIndex, originalValue in ");
    expect(result.source).toMatch(/return originalValue2?\b/);
  } else expect(result.source).not.toMatch(/sourceIndex|originalValue/);
  const vm = process.env.LUVEX_NATIVE_LUAU;
  if (!vm) return;
  const dir = mkdtempSync(join(tmpdir(), "luvex-native-iterator-"));
  try {
    const run = (body: string) => {
      const path = join(dir, "input.luau");
      writeFileSync(path, `local function run(...)
${body}
end
local a = table.pack(run({3, 4, 8}))
local b = table.pack(run({}))
print(a.n, a[1], a[2], a[3][1](), a[3][2](), a[3][3](), a[4], b.n, b[1], #b[3])
`);
      return execFileSync(vm, ["-O2", path], {encoding: "utf8", timeout: 5000});
    };
    const original = run(read("source.luau").toString());
    expect(original.trim()).toBe("4\t15\tnil\t6\t14\t30\tnil\t4\t0\t0");
    expect(run(result.source)).toBe(original);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

it.each(["list-and-phi-native-O0g2", "list-and-phi-native-O2g2", "list-and-phi-native-O2g1", "list-and-phi-O2g2"])(
  "retains exact list and phi names only with a proved lifetime in %s", fixture => {
    const shadow = fixture === "list-and-phi-O2g2";
    const bytes = read(fixture + ".luauc");
    const hash = read("sha256.txt").toString().split("\n").find(row => row.endsWith(fixture + ".luauc"))?.split(" ")[0];
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(hash);
    const result = decompile(bytes, {opcodeEncoding: "official"});
    if (!result.ok) throw Error(result.error);
    expect(result.validation).toEqual([]);
    if (!shadow && fixture.endsWith("g2")) {
      expect(result.source).toMatch(/local numbers(?:: number)?, chars(?:: number)? = 0, 0/);
      expect(result.source).toContain('local container = { "abc", 4, "de", 8 }');
      expect(result.source).toContain('local nextContainer = { "late", 7, "tail" }');
    }
    if (fixture.endsWith("g1")) expect(result.source).not.toMatch(/\b(container|nextContainer|numbers|chars)\b/);
    const vm = process.env.LUVEX_NATIVE_LUAU;
    if (!vm) return;
    const dir = mkdtempSync(join(tmpdir(), "luvex-native-list-phi-"));
    try {
      const run = (body: string) => {
        const path = join(dir, "input.luau");
        writeFileSync(path, `local function run(...)
${body}
end
local a = table.pack(run("abc"))
${shadow ? 'local pair = a[3](); print(a.n, a[1][1], a[1][2], a[2], a[1] ~= pair, pair[1], pair[2], a[4])'
          : 'print(a.n, a[1][1], a[2], a[3], a[4], a[5], a[6], a[7], a[8], a[9])'}
`);
        return execFileSync(vm, ["-O2", path], { encoding: "utf8", timeout: 5000 });
      };
      const original = run(read(shadow ? "list-and-phi.luau" : "list-and-phi-native.luau").toString());
      expect(original.trim()).toBe(shadow ? "4\tabc\t4\tnil\ttrue\t12\t3\tnil" : "9\tabc\tnil\t12\t5\tlate\t7\t4\t4\tnil");
      expect(run(result.source)).toBe(original);
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  });

it("rejects a competing register with the same native debug claim", () => {
  const {module} = decodeOnly(read("list-and-phi-native-O2g2.luauc"), {opcodeEncoding: "official"});
  const original = module.prototypes[module.mainProtoId]!;
  const owner = original.locals.find(local => local.name === "numbers")!;
  expect(owner).toBeDefined();
  const count = (fn: ReturnType<typeof reconstructFunction>) => fn.body.statements.filter(
    s => s.kind === "local" && s.names.length === 2 && s.names[0] === "numbers" && s.names[1] === "chars").length;
  expect(count(reconstructFunction(module, original))).toBe(1);
  const conflict = {...original, locals: [...original.locals, {...owner, register: original.maxStackSize - 1}]};
  const disputed = {...module, prototypes: module.prototypes.map(p => p === original ? conflict : p)};
  expect(count(reconstructFunction(disputed, conflict))).toBe(0);
});
