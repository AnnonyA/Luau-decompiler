import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {analyzePrototype} from "../src/index.js";
import {provesPrivateOpenListSuffix} from "../src/reconstruct/PrivateOpenListSuffix.js";
import {abc,ad,decode,Opcode,proto,sourceOf} from "./helpers.ts";

it.each(["private","branch-filled prefix","ordinary constructor"] as const)(
  "preserves sparse slots, open arity and callback order (%s)",variant=>{
    const ordinary=variant==="ordinary constructor",branch=variant==="branch-filled prefix";
    const start=ordinary?2:branch?17:98;
    const write=(value:number)=>[ad(Opcode.LOADN,4,value),abc(Opcode.SETLIST,3,4,2),start-1];
    const prefix=ordinary?[]:branch?[
      ad(Opcode.JUMPIFNOT,0,4),...write(9),ad(Opcode.JUMP,0,3),...write(10),
    ]:write(9);
    const body=proto({numParams:3,maxStackSize:8,instructions:[
      abc(Opcode.NEWTABLE,3),start,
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

it.each([false, true])("checks all paths through a wide prefix, without overlooking a late alias (%s)", aliases => {
  const offset = 98;
  const ops = [
    abc(Opcode.NEWTABLE, 3), offset,
    ad(Opcode.LOADN, 4, 41), abc(Opcode.SETLIST, 3, 4, 2), 1,
    ...Array.from({ length: 145 }, () => ad(Opcode.JUMP, 0, 0)),
    ...(aliases ? [abc(Opcode.MOVE, 2, 3)] : []),
    abc(Opcode.MOVE, 4, 1), abc(Opcode.CALL, 4, 1, 0),
    abc(Opcode.SETLIST, 3, 4, 0), offset, abc(Opcode.RETURN, 3, 2),
  ];
  const raw = decode(proto({ numParams: 3, maxStackSize: 8, instructions: ops })).module.prototypes[0]!;
  const { cfg, dominators } = analyzePrototype(raw);
  expect(cfg.blocks.length).toBeGreaterThan(128);
  const sink = raw.instructions.find(i => i.opcode === Opcode.SETLIST && i.c === 0)!;
  expect(provesPrivateOpenListSuffix(sink, raw.instructions[0], offset, cfg, dominators)).toBe(!aliases);
});

it.each(["private entries", "left alias", "different capacity"] as const)(
  "checks both allocation entries before replacing the joined private array (%s)", variant => {
    const start = 97;
    const ops = [
      ad(Opcode.JUMPIFNOT, 0, 4),
      abc(Opcode.NEWTABLE, 3), start,
      variant === "left alias" ? abc(Opcode.MOVE, 2, 3) : abc(Opcode.NOP, 0),
      ad(Opcode.JUMP, 0, 2),
      abc(Opcode.NEWTABLE, 3), variant === "different capacity" ? start + 1 : start,
      ad(Opcode.LOADN, 4, 41),
      abc(Opcode.SETLIST, 3, 4, 2), 1,
      abc(Opcode.MOVE, 4, 1), abc(Opcode.CALL, 4, 1, 0),
      abc(Opcode.SETLIST, 3, 4, 0), start, abc(Opcode.RETURN, 3, 2),
    ];
    const raw = decode(proto({numParams: 3, maxStackSize: 8, instructions: ops})).module.prototypes[0]!;
    const {cfg, dominators} = analyzePrototype(raw);
    const sink = raw.instructions.find(i => i.opcode === Opcode.SETLIST && i.c === 0)!;
    const join = cfg.blockOfPc.get(sink.pc)!;
    const arms = raw.instructions.filter(i => i.opcode === Opcode.NEWTABLE)
      .map(allocation => ({predecessor: cfg.blockOfPc.get(allocation.pc)!, allocation}));
    expect(provesPrivateOpenListSuffix(sink, undefined, start, cfg, dominators, {join, arms}))
      .toBe(variant === "private entries");
  },
);

it.each([false, true])("allows fixed prefix batches before the private join but rejects suffix overlap (%s)", overlap => {
  const start = 97;
  const ops = [
    ad(Opcode.JUMPIFNOT, 0, 6),
    abc(Opcode.NEWTABLE, 3), start,
    ad(Opcode.LOADN, 4, 41),
    abc(Opcode.SETLIST, 3, 4, 2), overlap ? start : 1,
    ad(Opcode.JUMP, 0, 5),
    abc(Opcode.NEWTABLE, 3), start,
    ad(Opcode.LOADN, 4, 42),
    abc(Opcode.SETLIST, 3, 4, 2), 1,
    abc(Opcode.MOVE, 4, 1), abc(Opcode.CALL, 4, 1, 0),
    abc(Opcode.SETLIST, 3, 4, 0), start, abc(Opcode.RETURN, 3, 2),
  ];
  const raw = decode(proto({numParams: 3, maxStackSize: 8, instructions: ops})).module.prototypes[0]!;
  const {cfg, dominators} = analyzePrototype(raw);
  const sink = raw.instructions.find(i => i.opcode === Opcode.SETLIST && i.c === 0)!;
  const join = cfg.blockOfPc.get(sink.pc)!;
  const arms = raw.instructions.filter(i => i.opcode === Opcode.NEWTABLE)
    .map(allocation => ({predecessor: cfg.blockOfPc.get(allocation.pc)!, allocation}));
  expect(provesPrivateOpenListSuffix(sink, undefined, start, cfg, dominators, {join, arms})).toBe(!overlap);
});
