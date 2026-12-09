import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect,it } from "vitest";
import { splitLoopEntryGuards } from "../src/decode/LoopEntryGuards.ts";
import { decompile } from "../src/decompile.ts";
import { abc, ad, decode, Opcode as op, proto } from "./helpers.ts";

it.each(["equal", "changed literal", "changed polarity", "polling adapter", "initially false"] as const)(
  "joins the first while trip only with the same literal test and continuations (%s)", variant=>{
    const {module}=decode(proto({numParams:1,maxStackSize:5,
      constants:[1,10,2,3].map(value=>({kind:"number" as const,value})),
      instructions:[
        ad(op.LOADN,1,variant==="initially false"?5:0),ad(op.JUMPIF,0,7),
        ad(op.LOADN,2,4),abc(op.ADDK,1,1,0),abc(op.MULK,3,1,1),
        ad(op.JUMPXEQKN,1,12),2,
        ad(variant==="polling adapter"?op.JUMPBACK:op.JUMP,0,8),abc(op.NOP,0),
        ad(op.LOADN,2,4),ad(op.JUMPIFNOTLT,1,9),2,
        abc(op.ADDK,1,1,0),abc(op.MULK,3,1,1),
        ad(op.JUMPXEQKN,1,3),variant==="changed literal"?3:variant==="changed polarity"?0x80000002:2,
        ad(op.JUMPBACK,0,-8),abc(op.NOP,0),
        abc(op.MOVE,4,1),ad(op.JUMPBACK,0,-11),
        abc(op.RETURN,1,2),
      ],
    }));
    const input=module.prototypes[module.mainProtoId]!;
    const result=splitLoopEntryGuards(input);
    if(variant!=="equal") { expect(result.instructions[1]?.opcode).toBe(op.JUMPIF); return; }
    expect(result.instructions[1]).toMatchObject({opcode:op.JUMP,jumpTarget:9});
    expect([...result.code.slice(2)]).toEqual([...input.code.slice(2)]);
  },
);

it("runs each pocket of a native while, including the shared continue and captures",()=>{
  const read=(name:string)=>readFileSync(new URL("./fixtures/peeled-while-constant-capture/"+name,import.meta.url));
  const bytes=read("witness.luauc"), expected=read("expected.txt").toString();
  expect(createHash("sha256").update(bytes).digest("hex")).toBe("b36f8d87e49e341f7cb68503d1e3f3e2c40aa4bc3e3aea0227251c7f09e9ef76");
  expect(expected.trim().split("\n")).toHaveLength(47);
  expect(expected).toContain("L39\t4\t11\t12\t41\t4\n");
  expect(expected).toContain("L41\t4\t11\t12\t41\t4\n");
  const result=decompile(bytes,{opcodeEncoding:"official"});
  if(!result.ok)throw Error(result.error);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-peeled-constant-while-"));
  try {
    const path=join(dir,"decompiled.luau");
    writeFileSync(path,`function out(label, ...)
  if label == "L39" or label == "L41" then print(label, select("#", ...), ...)
  else print(label, select("#", ...)) end
end
`+result.source);
    expect(execFileSync(vm,["-O0",path],{encoding:"utf8",timeout:10000})).toBe(expected);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

it.each(["same increment", "different addend", "not an increment", "initial comparison false", "poll in bypass"] as const)(
  "shares only the exact first increment after a known primitive while test (%s)", variant=>{
    const arithmetic=variant==="not an increment"?op.MUL:op.ADD;
    const {module}=decode(proto({numParams:1,maxStackSize:5,instructions:[
      ad(op.LOADN,1,variant==="initial comparison false"?4:0),
      ad(op.JUMPIFNOT,0,4), // native header at 6
      ad(op.LOADN,2,4),ad(op.LOADN,3,variant==="different addend"?2:1),abc(arithmetic,1,1,3),
      ad(variant==="poll in bypass"?op.JUMPBACK:op.JUMP,0,6),
      ad(op.LOADN,2,4),ad(op.JUMPIFNOTLT,1,5),2,
      ad(op.LOADN,3,1),abc(arithmetic,1,1,3),ad(op.JUMP,0,0),
      ad(op.JUMPBACK,0,-7),abc(op.RETURN,1,2),
    ]}));
    const input=module.prototypes[module.mainProtoId]!;
    const result=splitLoopEntryGuards(input);
    if(variant!=="same increment"){expect(result.instructions[1]?.opcode).toBe(op.JUMPIFNOT);return;}
    expect(result.instructions[1]).toMatchObject({opcode:op.JUMP,jumpTarget:6});
    expect([...result.code.slice(2)]).toEqual([...input.code.slice(2)]);
  },
);
