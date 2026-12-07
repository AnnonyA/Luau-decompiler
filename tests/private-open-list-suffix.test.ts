import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {analyzePrototype} from "../src/index.js";
import {provesPrivateOpenListSuffix} from "../src/reconstruct/PrivateOpenListSuffix.js";
import {abc,ad,decode,Opcode,proto,sourceOf} from "./helpers.ts";

it.each(["private","branch-filled prefix","joined allocations","ordinary constructor"] as const)(
  "preserves sparse slots, open arity and callback order (%s)",variant=>{
    const ordinary=variant==="ordinary constructor",branch=variant==="branch-filled prefix";
    const start=ordinary?2:branch?17:98;
    const write=(value:number)=>[ad(Opcode.LOADN,4,value),abc(Opcode.SETLIST,3,4,2),start-1];
    const prefix=ordinary?[]:branch?[
      ad(Opcode.JUMPIFNOT,0,4),...write(9),ad(Opcode.JUMP,0,3),...write(10),
    ]:write(9);
    const allocation=variant==="joined allocations"? [
      ad(Opcode.JUMPIFNOT,0,3),abc(Opcode.NEWTABLE,3),start,ad(Opcode.JUMP,0,2),
      abc(Opcode.NEWTABLE,3),start,
    ]:[abc(Opcode.NEWTABLE,3),start];
    const body=proto({numParams:3,maxStackSize:8,instructions:[
      ...allocation,
      ad(Opcode.LOADN,4,41),abc(Opcode.SETLIST,3,4,2),1,
      ...prefix,abc(Opcode.MOVE,4,1),abc(Opcode.CALL,4,1,0),
      abc(Opcode.SETLIST,3,4,0),start,abc(Opcode.RETURN,3,2),
    ]});
    const source=sourceOf(proto({children:[body],instructions:[ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2)]}));
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)return;
    const dir=mkdtempSync(join(tmpdir(),"luvex-open-suffix-"));
    try{
      const file=join(dir,"suffix.luau");
      writeFileSync(file,`local run=(function()
${source}
end)()
local a=run(true,function() print("callback"); return 11,nil,13 end)
print(a[1],a[${start-1}],a[${start}],a[${start+1}],a[${start+2}])
local b=run(false,function() print("no values"); return end)
print(b[1],b[${start-1}],b[${start}],b[${start+1}],b[${start+2}])
`);
      const previous=ordinary?41:9;
      expect(execFileSync(vm,[file],{encoding:"utf8",timeout:5000})).toBe(
        `callback\n41\t${previous}\t11\tnil\t13\nno values\n41\t${branch?10:previous}\tnil\tnil\tnil\n`);
    }finally{rmSync(dir,{recursive:true,force:true});}
  },
);


it.each(["alias", "overwrite", "array capacity"] as const)(
  "does not coalesce the allocation when the proof fails (%s)", variant => {
    const start = 98;
    const ops = [
      abc(Opcode.NEWTABLE, 3), variant === "array capacity" ? start + 1 : start,
      ad(Opcode.LOADN, 4, 9), abc(Opcode.SETLIST, 3, 4, 2), variant === "overwrite" ? start + 2 : start - 1,
      ...(variant === "alias" ? [abc(Opcode.MOVE, 2, 3)] : []),
      abc(Opcode.MOVE, 4, 1), abc(Opcode.CALL, 4, 1, 0),
      abc(Opcode.SETLIST, 3, 4, 0), start, abc(Opcode.RETURN, 3, 2),
    ];
    const raw = decode(proto({numParams: 3, instructions: ops})).module.prototypes[0]!;
    const {cfg, dominators} = analyzePrototype(raw);
    const sink = raw.instructions.find(i => i.opcode === Opcode.SETLIST && i.c === 0)!;
    expect(provesPrivateOpenListSuffix(sink, raw.instructions[0], start, cfg, dominators)).toBe(false);
  },
);


it.each(["private", "aliased in one arm", "different sizing"] as const)(
  "checks both ways into the joined allocation (%s)", variant => {
    const start = 49;
    const observed = variant === "aliased in one arm";
    const raw = decode(proto({numParams: 3, maxStackSize: 8, instructions: [
      ad(Opcode.JUMPIFNOT, 0, observed ? 4 : 3),
      abc(Opcode.NEWTABLE, 3), start,
      ...(observed ? [abc(Opcode.MOVE, 2, 3)] : []),
      ad(Opcode.JUMP, 0, 2),
      abc(Opcode.NEWTABLE, 3), variant === "different sizing" ? start + 1 : start,
      ad(Opcode.LOADN, 4, 9), abc(Opcode.SETLIST, 3, 4, 2), 1,
      abc(Opcode.MOVE, 4, 1), abc(Opcode.CALL, 4, 1, 0),
      abc(Opcode.SETLIST, 3, 4, 0), start, abc(Opcode.RETURN, 3, 2),
    ]})).module.prototypes[0]!;
    const {cfg, dominators} = analyzePrototype(raw);
    const sink = raw.instructions.find(i => i.opcode === Opcode.SETLIST && i.c === 0)!;
    const entries = raw.instructions.filter(i => i.opcode === Opcode.NEWTABLE);
    const join = cfg.blockOfPc.get(sink.pc)!;
    expect(provesPrivateOpenListSuffix(sink, undefined, start, cfg, dominators, {join, entries}))
      .toBe(variant === "private");
  },
);

it.each([false,true])("proves a long prefix packet by packet (observed=%s)", observed => {
  const start = 9;
  const instructions = [abc(Opcode.NEWTABLE, 3), start];
  for (let packet = 1; packet < start; packet++) {
    for (let branch = 0; branch < 12; branch++) {
      instructions.push(
        ad(Opcode.JUMPIF, 0, 1),
        observed && packet === 6 && branch === 2 ? abc(Opcode.MOVE, 2, 3) : abc(Opcode.NOP),
      );
    }
    instructions.push(ad(Opcode.LOADN, 4, packet), abc(Opcode.SETLIST, 3, 4, 2), packet);
  }
  instructions.push(abc(Opcode.MOVE, 4, 1), abc(Opcode.CALL, 4, 1, 0),
    abc(Opcode.SETLIST, 3, 4, 0), start, abc(Opcode.RETURN, 3, 2));
  const raw = decode(proto({numParams: 3, maxStackSize: 8, instructions})).module.prototypes[0]!;
  const {cfg, dominators} = analyzePrototype(raw);
  const sink = raw.instructions.find(i => i.opcode === Opcode.SETLIST && i.c === 0)!;
  expect(cfg.blocks.length).toBeGreaterThan(128);
  expect(provesPrivateOpenListSuffix(sink, raw.instructions[0], start, cfg, dominators)).toBe(!observed);
});
