import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.ts";
import { sharePeeledTableTripEntry } from "../src/decode/PeeledTableTripEntry.ts";
import { abc, ad, decode, Opcode as O, proto } from "./helpers.ts";

it.each(["same writes","different key","different value","observable effect","alternate first entry"] as const)(
  "preserves the table and physical step: %s", mode=>{
  const {module}=decode(proto({constants:[
    {kind:"string",value:"key"},{kind:"number",value:7},{kind:"string",value:"other"},{kind:"number",value:8},
  ], instructions:[
    ad(O.LOADN,0,2),ad(O.LOADN,1,1),ad(O.LOADN,2,1), // 0..2
    ad(O.FORNPREP,0,14),                             // 3 -> 18
    abc(O.NEWTABLE,3,0,0),0,                         // 4
    ad(O.LOADK,4,0),                                 // 6
    ad(O.LOADK,5,1),                                 // 7
    abc(O.SETTABLE,5,3,4),                           // 8
    abc(O.NOP,0,0,0),                                // 9 shared tail
    ad(O.FORNLOOP,0,1),                              // 10 -> 12
    ad(O.JUMP,0,6),                                  // 11 -> 18
    abc(O.NEWTABLE,3,0,0),0,                         // 12
    ad(O.LOADK,4,mode==="different key"?2:0),         // 14
    ...(mode==="observable effect"?[abc(O.CALL,5,1,1)]:[ad(O.LOADK,5,mode==="different value"?3:1)]),
    abc(O.SETTABLE,5,3,4),                           // 16
    ad(O.JUMP,0,-9),   // 17 -> 9
    abc(O.RETURN,3,2,0),                             // 18
    ...(mode==="alternate first entry"?[ad(O.JUMP,0,-16)]:[]), // 19 -> 4
  ]}));
  const p=module.prototypes[module.mainProtoId]!, q=sharePeeledTableTripEntry(p);
  if(mode!=="same writes"){expect(q).toBe(p);return;}
  expect(q.instructions.find(i=>i.pc===4)?.jumpTarget).toBe(12);
  expect(q.instructions.find(i=>i.pc===10)?.rawWord).toBe(p.instructions.find(i=>i.pc===10)?.rawWord);
});

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("reaches the final output after the rotated table loop",()=>{
  const bytes=readFileSync(new URL("./fixtures/peeled-table-trip/tail.luauc",import.meta.url));
  expect(createHash("sha256").update(bytes).digest("hex")).toBe("d42800bf72368eb27277b4215385b9b6e82cf4c9b1ccca646e5f792a91a9dcaa");
  const result=decompile(bytes);
  if(!result.ok)throw Error(result.error);
  const d=mkdtempSync(join(tmpdir(),"luvx-table-trip-"));
  try {
    const f=join(d,"control.luau"); writeFileSync(f,"function out(label, ...) print(label) end\n"+result.source);
    const lines=execFileSync(process.env.LUVEX_NATIVE_LUAU!,[f],{encoding:"utf8",timeout:5000}).trim().split("\n");
    expect(lines).toHaveLength(27);
    expect(lines.slice(-3)).toEqual(["L13","L14","L16"]);
  } finally { rmSync(d,{recursive:true,force:true}); }
});
