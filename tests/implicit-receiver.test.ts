import {readFileSync} from "node:fs";
import {expect, it} from "vitest";
import {decompile} from "../src/decompile.ts";
import {canIntroduceImplicitSelf} from "../src/analysis/Bindings.ts";
import {block, ident} from "../src/ast/Ast.ts";

it.each([0, 1, 2].flatMap(o => [1, 2].map(g => `O${o}g${g}`)))(
  "does not capture the constructor's parent under its own object (%s)", profile => {
    const bytes = readFileSync(new URL(`./fixtures/implicit-receiver/${profile}.luauc`, import.meta.url));
    const result = decompile(bytes, {opcodeEncoding:"official"});
    if (!result.ok) throw new Error(result.error);
    const constructor = result.ast.body.statements.find(s => s.kind === "function-decl" && /[.:]new$/.test(s.name));
    expect(constructor?.kind).toBe("function-decl");
    if (constructor?.kind !== "function-decl") return;
    const method = constructor.name.endsWith(":new");
    if (profile.endsWith("g2")) expect(method).toBe(false);
    expect(constructor.params).toHaveLength(method ? 0 : 1);
    const parent = method ? "self" : constructor.params[0]!;
    const assignment = constructor.body.statements.find(s => s.kind === "assign" &&
      s.targets[0]?.kind === "property" && s.targets[0].name === "parent");
    expect(assignment).toMatchObject({values:[ident(parent)]});
    expect(result.source).toContain(":parentKind()");
  },
);
it("refuses to shadow a distinct self formal or a free self binding", () => {
  expect(canIntroduceImplicitSelf({params:["object", "self"], body:block([])})).toBe(false);
  expect(canIntroduceImplicitSelf({params:["object"], body:block([{kind:"return", values:[ident("self")]}])})).toBe(false);
  expect(canIntroduceImplicitSelf({params:["object"], body:block([{kind:"return", values:[ident("object")]}])})).toBe(true);
});

it.each([0, 1, 2])("keeps a source-named data argument distinct from self at O%s", level => {
  const file = new URL(`./fixtures/receiver-entry-evidence/O${level}g2.luauc`, import.meta.url);
  const result = decompile(readFileSync(file), {opcodeEncoding:"official"});
  if (!result.ok) throw new Error(result.error);
  expect(result.validation).toEqual([]);
  expect(result.source).toMatch(/function API\.sample\(point\)/);
  expect(result.source).toContain("return point.X, point.Y");
  expect(result.source).toMatch(/function API:count\(\)/);
  expect(result.source).toContain("return self.total");
  expect(result.source).toMatch(/function API\.unused\(self, result\)/);
});
