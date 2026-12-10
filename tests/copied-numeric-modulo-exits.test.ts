import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {shareCopiedNumericModuloEntry} from "../src/decode/CopiedNumericModuloEntry.ts";
import {shareCopiedNumericCaptureEntry} from "../src/decode/CopiedNumericCaptureEntry.ts";
import {encodeE} from "../src/decode/Opcode.ts";
import {decompile} from "../src/decompile.ts";
import {abc,ad,CaptureType,decode,Opcode as op,proto,strings} from "./helpers.ts";

it.each(["proved","different operand","different constant check","polling tail","foreign entry"] as const)(
  "shares modulo dispatch only if both exact routes agree (%s)",variant=>{
    const {module}=decode(proto({numParams:1,maxStackSize:8,
      constants:[{kind:"number",value:2},{kind:"number",value:0},{kind:"number",value:1}],instructions:[
        ad(op.FORNPREP,2,12),ad(op.JUMPIF,0,6),abc(op.MODK,5,4,0),
        ad(op.JUMPXEQKN,5,8),1,abc(op.MOVE,6,4),
        ad(variant==="polling tail"?op.JUMPBACK:op.JUMP,0,5),abc(op.NOP,0),
        abc(op.MODK,5,variant==="different operand"?3:4,0),
        ad(op.JUMPXEQKN,5,2),variant==="different constant check"?2:1,abc(op.MOVE,6,4),
        ad(op.FORNLOOP,2,-5),variant==="foreign entry"?ad(op.JUMPIF,0,-5):abc(op.RETURN,6,2),
        abc(op.RETURN,6,2),
      ],
    }));
    const input=module.prototypes[module.mainProtoId]!;
    const result=shareCopiedNumericModuloEntry(input);
    if(variant!=="proved"){expect(result).toBe(input);return;}
    expect(result.instructions[1]).toMatchObject({opcode:op.JUMP,jumpTarget:8});
    expect([...result.code.slice(2)]).toEqual([...input.code.slice(2)]);
  },
);

it("preserves output both after the copied exit and after the later modulo dispatch",()=>{
  const read=(f:string)=>readFileSync(new URL("./fixtures/copied-numeric-modulo-exits/"+f,import.meta.url));
  const bytes=read("witness.luauc"), expected=read("expected.txt").toString();
  expect(createHash("sha256").update(bytes).digest("hex")).toBe("3fe863d15d177f5fc82cd2b71ac38e5caa11b23912e76eca492542115028a8b1");
  expect(expected.trim().split("\n")).toHaveLength(66);
  expect(expected).toMatch(/^L28\t/m);
  expect(expected).toMatch(/^L60\t/m);
  const result=decompile(bytes,{opcodeEncoding:"official"});
  if(!result.ok)throw Error(result.error);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-modulo-dispatch-"));
  try {
    const path=join(dir,"decompiled.luau");
    writeFileSync(path,`function out(label, ...)
  if label == "L28" or label == "L60" then print(label, select("#", ...), ...)
  else print(label, select("#", ...)) end
end
`+result.source);
    expect(execFileSync(vm,["-O0",path],{encoding:"utf8",timeout:10000})).toBe(expected);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

it.each(["proved","changed lookup","polling bridge","external entry"] as const)(
  "preserves both copied exit packets without moving the lookups (%s)",variant=>{
    const arm=[ad(op.LOADN,8,4),ad(op.NEWCLOSURE,8,0),abc(op.CAPTURE,CaptureType.REF,7),abc(op.CLOSEUPVALS,7)];
    const child=proto({numUpvalues:1,instructions:[abc(op.GETUPVAL,0,0),abc(op.RETURN,0,2)]});
    const {module}=decode(proto({numParams:1,maxStackSize:10,children:[child],constants:strings("emit","done","other"),instructions:[
      ad(op.FORNPREP,2,15),ad(op.JUMPIF,0,5),...arm,ad(op.JUMP,0,4),...arm,
      ad(op.FORNLOOP,2,-5),abc(op.GETGLOBAL,5),0,ad(op.LOADK,6,1),
      variant==="polling bridge"?encodeE(op.JUMPX,3):ad(op.JUMP,0,3),
      abc(op.GETGLOBAL,5),variant==="changed lookup"?2:0,ad(op.LOADK,6,1),abc(op.RETURN,6,2),
      variant==="external entry"?ad(op.JUMPIF,0,-3):abc(op.RETURN,6,2),abc(op.RETURN,6,2),
    ]}));
    const input=module.prototypes[module.mainProtoId]!;
    const result=shareCopiedNumericCaptureEntry(input);
    if(variant!=="proved"){expect(result).toBe(input);return;}
    expect(result.instructions[1]).toMatchObject({opcode:op.JUMP,jumpTarget:7});
    expect([...result.code.slice(2)]).toEqual([...input.code.slice(2)]);
  },
);
