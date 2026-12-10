import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { retainProvenNumericSkip } from "../src/decode/ZeroTripNumericEntry.ts";
import { decompile } from "../src/decompile.ts";
import { abc, ad, decode, Opcode as O, proto } from "./helpers.ts";

it.each(["outside positive", "outside negative", "live first trip", "normal header", "would coerce", "late entry"] as const)(
  "only retains the native numeric skip after three definite numeric loads: %s", mode => {
    const descending=mode==="outside negative";
    const {module}=decode(proto({numParams:1,constants:[{kind:"string",value:"1"}],instructions:[
      mode==="late entry"?ad(O.JUMPIF,0,2):abc(O.LOADB,6,0,1), // 0 -> 3 or native skip endpoint 2
      abc(O.LOADB,6,1,0),                                    // 1
      ad(O.LOADN,2,descending?1:mode==="live first trip"?1:3), // 2 index
      mode==="would coerce"?ad(O.LOADK,0,0):ad(O.LOADN,0,descending?3:1), // 3 limit
      ad(O.LOADN,1,descending?-1:1),                          // 4 step
      ad(O.FORNPREP,0,5),                                    // 5 -> 11 or first body 6
      abc(O.NOP,0,0,0),                                      // 6
      ad(O.JUMP,0,1),                                        // 7 -> 9
      abc(O.NOP,0,0,0),                                      // 8
      ad(O.FORNLOOP,0,mode==="normal header"?-4:-2),           // 9 -> 6 or 8
      ad(O.JUMP,0,0),                                        // 10
      abc(O.RETURN,0,1,0),                                   // 11
    ]}));
    const p=module.prototypes[module.mainProtoId]!, q=retainProvenNumericSkip(p);
    if(mode==="outside positive"||mode==="outside negative") {
      expect(q.instructions.find(x=>x.pc===5)?.opcode).toBe(O.JUMP);
      expect(q.instructions.find(x=>x.pc===5)?.jumpTarget).toBe(11);
      expect(q.instructions.find(x=>x.pc===9)?.rawWord).toBe(p.instructions.find(x=>x.pc===9)?.rawWord);
    } else expect(q).toBe(p);
  });

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("retains the native continuation after a zero-trip split entry",()=>{
  const bytes=readFileSync(new URL("./fixtures/zero-trip-numeric-entry/tail.luauc",import.meta.url));
  expect(createHash("sha256").update(bytes).digest("hex")).toBe("8349b6d241dca83bfaf894e4a1a4cc7917a35340e5e6861bd6582983f4d34cb6");
  const result=decompile(bytes);
  if(!result.ok) throw Error(result.error);
  const dir=mkdtempSync(join(tmpdir(),"luvx-numeric-skip-"));
  try {
    const file=join(dir,"output.luau");
    writeFileSync(file,"function out(label, ...) print(label) end\n"+result.source);
    expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!,[file],{encoding:"utf8",timeout:5000})).toBe("L1\nL2\nL4\nL6\nL7\nL8\nL9\n");
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
