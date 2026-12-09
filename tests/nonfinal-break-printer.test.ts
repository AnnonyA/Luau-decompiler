import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { block, chunk, ident, lit, type Statement } from "../src/ast/Ast.ts";
import { decompile } from "../src/decompile.ts";
import { printLuau } from "../src/print/LuauPrinter.ts";

const terminalBreak: Statement = {kind: "break"};
const tail: Statement = {kind: "assign", targets: [ident("value")], values: [lit(1)]};

it("makes a nonfinal break terminal in a plain scope without moving its tail", () => {
  const ast = chunk([{kind: "repeat", test: ident("value"), body: block([terminalBreak, tail])}]);
  expect(printLuau(ast)).toBe("repeat\n    do break end\n    value = 1\nuntil value\n");
});

it("leaves an already-terminal break plain", () => {
  const ast = chunk([{kind: "repeat", test: ident("value"), body: block([tail, terminalBreak])}]);
  expect(printLuau(ast)).toBe("repeat\n    value = 1\n    break\nuntil value\n");
});

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("keeps the frozen nested repeat parseable and executes its original observation sequence", () => {
  const input = readFileSync(new URL("./fixtures/nonfinal-break/nested-repeat.luauc", import.meta.url));
  const expected = readFileSync(new URL("./fixtures/nonfinal-break/expected-labels.txt", import.meta.url), "utf8");
  expect(createHash("sha256").update(input).digest("hex")).toBe("a909b979ad7a0487fb1ce4f94273e995e86be6c1032ad30d7735ba2affe97526");
  const result = decompile(input);
  if (!result.ok) throw Error(result.error);
  const dir = mkdtempSync(join(tmpdir(), "luvx-nonfinal-break-"));
  try {
    const file = join(dir, "output.luau");
    writeFileSync(file, "function out(label, ...) print(label) end\n" + result.source);
    expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!, [file], {encoding: "utf8", timeout: 5000})).toBe(expected);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
