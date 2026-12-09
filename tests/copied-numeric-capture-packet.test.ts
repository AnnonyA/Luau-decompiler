import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {decompile} from "../src/decompile.ts";
import {expect,it} from "vitest";
import {shareCopiedNumericCaptureEntry} from "../src/decode/CopiedNumericCaptureEntry.ts";
import {encodeE} from "../src/decode/Opcode.ts";
import {abc,ad,CaptureType,decode,Opcode as op,proto} from "./helpers.ts";

it.each(["same", "copies other cell", "other child", "different store", "poll", "foreign entry", "large prototype"] as const)(
  "shares only an identical numeric capture and close packet (%s)", variant => {
    const child = proto({numUpvalues:1,instructions:[abc(op.GETUPVAL,0,0),abc(op.RETURN,0,2)]});
    function arm(right:boolean) {
      return [
        ad(op.LOADN,8,4),abc(op.MUL,7,4,8),
        ad(op.NEWCLOSURE,8,right&&variant==="other child"?1:0),
        abc(op.CAPTURE,CaptureType.REF,right&&variant==="copies other cell"?6:7),
        abc(op.SETTABLE,8,right&&variant==="different store"?1:0,4),
        abc(op.CLOSEUPVALS,7),
      ];
    }
    const {module}=decode(proto({numParams:2,maxStackSize:10,children:[child,child],instructions:[
      ad(op.FORNPREP,2,15),ad(op.JUMPIF,1,7),
      ...arm(false),variant==="poll"?encodeE(op.JUMPX,6):ad(op.JUMP,0,6),...arm(true),
      ad(op.FORNLOOP,2,-7),
      variant==="foreign entry"?ad(op.JUMPIF,1,-5):abc(op.RETURN,0,2),abc(op.RETURN,0,2),
      ...(variant==="large prototype"?Array.from({length:3000},()=>abc(op.NOP,0)):[]),
    ]}));
    const input=module.prototypes[module.mainProtoId]!;
    const output=shareCopiedNumericCaptureEntry(input);
    if(variant!=="same"){expect(output).toBe(input);return;}
    expect(output.instructions[1]).toMatchObject({opcode:op.JUMP,jumpTarget:9});
    expect([...output.code.slice(2)]).toEqual([...input.code.slice(2)]);
  },
);

it("retains the per-iteration captured values and every later observation",()=>{
  const read=(name:string)=>readFileSync(new URL("./fixtures/copied-numeric-capture-packet/"+name,import.meta.url));
  const bytes=read("witness.luauc"), expected=read("expected.txt").toString();
  expect(createHash("sha256").update(bytes).digest("hex")).toBe("5c582a9cf2ce5baa0dee63a1ff83e4ed599d745d3d5f7d5fdb8f9b234426b4f7");
  expect(expected.trim().split("\n")).toHaveLength(34);
  expect(expected).toContain("L22\t3\t6\t7\t12\n");
  const result=decompile(bytes,{opcodeEncoding:"official"});
  if(!result.ok)throw Error(result.error);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-copied-captures-"));
  try {
    const path=join(dir,"decompiled.luau");
    writeFileSync(path,`function out(label, ...)
  if label == "L22" then print(label, select("#", ...), ...)
  else print(label, select("#", ...)) end
end
`+result.source);
    expect(execFileSync(vm,["-O0",path],{encoding:"utf8",timeout:10000})).toBe(expected);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
