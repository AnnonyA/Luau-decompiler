import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { decompile } from "../src/decompile.ts";
import { expect, it } from "vitest";
import { abc, ad, Opcode, proto, ret, sourceOf } from "./helpers.ts";

it("does not add a continue when the nested iterator leads to shared post-branch work", () => {
    const output = sourceOf(proto({
      numParams: 3, constants: [{kind: "number", value: 1}, {kind: "number", value: 2}],
      instructions: [
        ad(Opcode.LOADN, 1, 0), ad(Opcode.JUMPIFNOT, 0, 14), ad(Opcode.JUMPIFNOT, 2, 8),
        ad(Opcode.LOADN, 3, 1), ad(Opcode.LOADN, 4, 1), ad(Opcode.LOADN, 5, 1),
        ad(Opcode.FORNPREP, 3, 2), abc(Opcode.ADDK, 1, 1, 0), ad(Opcode.FORNLOOP, 3, -2),
        ad(Opcode.JUMP, 0, 1), ret(),
        abc(Opcode.ADDK, 1, 1, 1), abc(Opcode.LOADB, 0, 0), ad(Opcode.JUMPBACK, 0, -13),
        ret(), ret(), abc(Opcode.RETURN, 1, 2),
      ],
    }));
    expect(output).toMatch(/\bfor\b/);
    expect(output).toMatch(/\bwhile\b/);
    expect(output).not.toMatch(/\bcontinue\b/);
});

it("emits the outer continue instead of running the other arms' increment again", () => {
  const bytes = readFileSync(new URL("./fixtures/nested-iterator-resume/nested-iterator-x5.luauc", import.meta.url));
  expect(createHash("sha256").update(bytes).digest("hex")).toBe("c120fa73e5442966d145c907d3bec054504db3edf85bd249172d9359c8a5dd80");
  const result = decompile(bytes);
  if (!result.ok) throw new Error(result.error);
  expect(result.validation).toEqual([]);
  expect(result.source.match(/for [^\n]+ = 1, 1 do\n[^\n]+ \+= 1\n +end\n +continue/g)).toHaveLength(2);
});
