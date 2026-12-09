import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decompile } from "../src/decompile.ts";
import { expect, it } from "vitest";
import { joinCopiedNumericCallBody } from "../src/decode/LoopEntryGuards.ts";
import { abc, ad, CaptureType, decode, Opcode as O, proto } from "./helpers.ts";

it.each(["exact pair", "different literal", "different capture", "wrong close", "polling transfer"] as const)(
  "shares identical snapshots before the one native write and close: %s", variant => {
    const { module } = decode(proto({
      maxStackSize: 9, children:[proto({numUpvalues:2,instructions:[abc(O.RETURN,0,1)]})],
      constants:[{kind:"number",value:2},{kind:"number",value:3}],
      instructions:[
        ad(O.LOADN,0,2),ad(O.LOADN,1,1),ad(O.LOADN,2,1),
        ad(O.FORNPREP,0,15),ad(O.JUMPIF,8,6), // 3 -> 19, 4 -> 11
        ad(O.LOADK,6,0),abc(O.MUL,4,2,6),ad(O.NEWCLOSURE,5,0),
        abc(O.CAPTURE,CaptureType.REF,4),abc(O.CAPTURE,CaptureType.VAL,2),
        ad(variant==="polling transfer"?O.JUMPBACK:O.JUMP,0,5), // 10 -> 16
        ad(O.LOADK,6,variant==="different literal"?1:0),abc(O.MUL,4,2,6),ad(O.NEWCLOSURE,5,0),
        abc(O.CAPTURE,CaptureType.REF,4),abc(O.CAPTURE,CaptureType.VAL,variant==="different capture"?1:2),
        abc(O.SETTABLE,5,7,2),abc(O.CLOSEUPVALS,variant==="wrong close"?5:4),
        ad(O.FORNLOOP,0,-8),abc(O.RETURN,0,1),
      ],
    }));
    const before=module.prototypes[module.mainProtoId]!;
    const after=joinCopiedNumericCallBody(before,module.prototypes);
    if(variant!=="exact pair"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===4)).toMatchObject({opcode:O.JUMP,jumpTarget:11});
    expect([...after.code.slice(5)]).toEqual([...before.code.slice(5)]);
  },
);

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("reaches the subsequent observations after the shared captured write", () => {
  const input = readFileSync(new URL("./fixtures/shared-capture-write-trip/observations.luauc", import.meta.url));
  expect(createHash("sha256").update(input).digest("hex")).toBe("8a36ad5b3dbe6ef17f65fbb6f8ff51d451a26d3c04b66da5913ccec310e2d48b");
  const result = decompile(input);
  if (!result.ok) throw Error(result.error);
  const dir = mkdtempSync(join(tmpdir(), "luvx-shared-capture-"));
  try {
    const file = join(dir, "output.luau");
    writeFileSync(file, "function out(label, ...) print(label) end\n" + result.source);
    const lines = execFileSync(process.env.LUVEX_NATIVE_LUAU!, [file], {encoding:"utf8",timeout:5000}).trim().split("\n");
    expect(lines).toHaveLength(37);
    expect(lines.slice(-5)).toEqual(["L41","L42","L43","L44","L54"]);
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
});
