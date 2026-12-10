import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {shareDuplicatedBoundWhileEntry} from "../src/decode/DuplicatedBoundWhileEntry.ts";
import {decompile} from "../src/decompile.ts";
import {abc,ad,decode,Opcode as op,proto} from "./helpers.ts";

it.each(["proved", "different bound", "live scratch", "unowned open stack", "foreign entry", "initially false"] as const)(
  "shares the polling header only with equal bounds and unobservable scratch (%s)",variant=>{
    const {module}=decode(proto({numParams:1,maxStackSize:10,isVararg:true,
      constants:[{kind:"number",value:1}],instructions:[
        ad(op.LOADN,1,variant==="initially false"?4:0),ad(op.JUMPIF,0,6),
        ad(op.LOADN,2,4),abc(op.MOVE,6,variant==="live scratch"?7:0),
        variant==="unowned open stack"?abc(op.CALL,3,0,1):ad(op.LOADN,7,9),abc(op.ADDK,1,1,0),
        ad(op.JUMPBACK,0,1),abc(op.NOP,0),
        abc(op.MOVE,6,0),ad(op.JUMPIFNOT,6,1),
        ad(op.LOADN,7,4),ad(op.JUMPIFNOT,6,4),abc(op.MOVE,2,7),
        ad(op.JUMPIFNOTLT,1,6),2,ad(op.JUMP,0,-13),
        ad(op.LOADN,2,variant==="different bound"?5:4),ad(op.JUMPIFNOTLT,1,2),2,ad(op.JUMP,0,-17),
        variant==="foreign entry"?ad(op.JUMP,0,-19):abc(op.RETURN,1,2),
      ],
    }));
    const input=module.prototypes[module.mainProtoId]!;
    const result=shareDuplicatedBoundWhileEntry(input);
    if(variant!=="proved"){expect(result).toBe(input);return;}
    expect(result.instructions[1]).toMatchObject({opcode:op.JUMP,jumpTarget:8});
    expect([...result.code.slice(2)]).toEqual([...input.code.slice(2)]);
  },
);

it("preserves the original capture, continue and open vararg continuation",()=>{
  const read=(f:string)=>readFileSync(new URL("./fixtures/duplicated-bound-while-entry/"+f,import.meta.url));
  const bytes=read("witness.luauc"), expected=read("expected.txt").toString();
  expect(createHash("sha256").update(bytes).digest("hex")).toBe("567eb5162d78424ebec5e2a23bd1d8c5d48f01377be6e29113e315975b0876d2");
  expect(expected.trim().split("\n")).toHaveLength(18);
  expect(expected).toContain("L13\t4\t11\t12\t31\t3\n");
  const result=decompile(bytes,{opcodeEncoding:"official"});
  if(!result.ok)throw Error(result.error);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-duplicated-bound-"));
  try {
    const path=join(dir,"decompiled.luau");
    writeFileSync(path,`function out(label, ...)
  if label == "L13" then print(label, select("#", ...), ...)
  else print(label, select("#", ...)) end
end
`+result.source);
    expect(execFileSync(vm,["-O0",path],{encoding:"utf8",timeout:10000})).toBe(expected);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
