import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.ts";

it.each(["O0g1", "O0g2", "O1g1", "O1g2", "O2g1", "O2g2"])(
  "puts the work on the only arm of the frozen %s branch",
  profile => {
    const fixture = (name: string) =>
      readFileSync(new URL(`fixtures/single-work-arm/${name}`, import.meta.url));
    const name = `${profile}.luauc`;
    const bytecode = fixture(name);
    const hash = fixture("sha256.txt").toString().split("\n")
      .find(line => line.endsWith(`  ${name}`))?.split("  ")[0];
    expect(createHash("sha256").update(bytecode).digest("hex")).toBe(hash);
    const result = decompile(bytecode, { opcodeEncoding: "official" });
    if (!result.ok) throw new Error(result.error);
    expect(result.validation).toEqual([]);
    expect(result.source).not.toMatch(/then\n\s*else/);
    expect(result.source).toMatch(/if \w+ == \w+ then/);
    expect(result.source).toMatch(/if \w+ < \w+ then/);
    expect(result.source.match(/\("guard"\)/g)).toHaveLength(1);
  },
);
