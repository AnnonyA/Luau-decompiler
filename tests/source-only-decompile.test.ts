import { expect, it } from "vitest";
import { decompile, decompileSource } from "../src/decompile.ts";
import { abc, ad, compile, Opcode, proto } from "./helpers.ts";

it("keeps decompilation and validation identical when disassembly is not requested", () => {
  const input=compile(proto({instructions:[ad(Opcode.LOADN,0,17),abc(Opcode.RETURN,0,2)]}));
  const detailed=decompile(input);
  expect(detailed.ok).toBe(true);
  if (!detailed.ok) throw Error(detailed.error);
  const {disassembly, ...rest}=detailed;
  expect(disassembly).toContain("LOADN");
  const sourceOnly = decompileSource(input);
  expect(JSON.stringify(sourceOnly)).toEqual(JSON.stringify(rest));
  expect(decompileSource(input)).not.toHaveProperty("disassembly");
});

it("preserves reported errors on malformed input", () => {
  const bytes=new Uint8Array([6,1]);
  expect(decompileSource(bytes)).toEqual(decompile(bytes));
  expect(decompileSource(bytes).ok).toBe(false);
});
