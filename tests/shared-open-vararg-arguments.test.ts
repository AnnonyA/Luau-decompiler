import {execFileSync} from "node:child_process";
import {mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect, it} from "vitest";
import {buildControlFlowGraph} from "../src/cfg/ControlFlowGraph.ts";
import {factorCompleteOpenArgumentEntries, factorOpenArgumentEntries, normalizeControlFlow} from "../src/decode/NormalizeControlFlow.ts";
import {abc, ad, CaptureType, decode, importConst, Opcode, proto, ret, sourceOf, strings} from "./helpers.ts";

it.each(["same", "different callee", "different first argument", "fixed pack", "poll"] as const)(
 "shares only the exact looked-up callee and open argument packet (%s)", variant=>{
  const packet=(right:boolean)=>[
    abc(Opcode.GETGLOBAL,2),right&&variant==="different callee"?2:0,
    ad(Opcode.LOADK,3,right&&variant==="different first argument"?3:1),
    abc(Opcode.GETVARARGS,4,right&&variant==="fixed pack"?2:0),
  ];
  const {module}=decode(proto({maxStackSize:8,numParams:1,isVararg:true,constants:strings("print","args","warn","other"),instructions:[
    abc(Opcode.PREPVARARGS,1),ad(Opcode.JUMPIFNOT,0,6),ad(Opcode.LOADN,1,17),...packet(false),
    ad(variant==="poll"?Opcode.JUMPBACK:Opcode.JUMP,0,5),ad(Opcode.LOADN,1,23),...packet(true),
    abc(Opcode.CALL,2,0,1),abc(Opcode.LOADNIL,2),abc(Opcode.RETURN,1,3),
  ]}));
  const normalized=normalizeControlFlow(module).prototypes[module.mainProtoId]!;
  const live=buildControlFlowGraph(normalized).blocks.filter(b=>!b.unreachable).flatMap(b=>b.instructions);
  expect(live.filter(i=>i.opcode===Opcode.GETVARARGS)).toHaveLength(variant==="same"?1:2);
  expect(live.some(i=>i.opcode===Opcode.JUMPBACK)).toBe(variant==="poll");
 });

it.each(["closed cell", "live cell", "different import", "interrupted edge"] as const)(
  "factors matching imported variadic calls without changing any live capture (%s)", variant => {
    const { module } = decode(proto({
      numParams: 1, isVararg: true,
      children: [proto({numUpvalues: 1, instructions: [ret()]})],
      constants: [...strings("print", "args", "warn"), importConst(["print"]), importConst(["warn"])],
      instructions: [
        abc(Opcode.PREPVARARGS, 1), ad(Opcode.NEWCLOSURE, 7, 0),
        abc(Opcode.CAPTURE, CaptureType.REF, 4),
        variant === "live cell" ? abc(Opcode.NOP, 0) : abc(Opcode.CLOSEUPVALS, 4),
        ad(Opcode.JUMPIFNOT, 0, 6),
        ad(Opcode.GETIMPORT, 2, 3), 0x40000000, ad(Opcode.LOADK, 3, 1), abc(Opcode.GETVARARGS, 4, 0),
        ad(variant === "interrupted edge" ? Opcode.JUMPBACK : Opcode.JUMP, 0, 5), ret(),
        ad(Opcode.GETIMPORT, 2, variant === "different import" ? 4 : 3),
        variant === "different import" ? 0x40200000 : 0x40000000,
        ad(Opcode.LOADK, 3, 1), abc(Opcode.GETVARARGS, 4, 0),
        abc(Opcode.CALL, 2, 0, 1), ret(),
      ],
    }));
    const original = module.prototypes[module.mainProtoId]!;
    const result = factorCompleteOpenArgumentEntries(original);
    const shared = variant === "closed cell";
    expect(result.instructions.find(i => i.pc === 5)?.opcode).toBe(shared ? Opcode.JUMP : Opcode.GETIMPORT);
    expect(result.instructions.find(i => i.pc === 5)?.jumpTarget).toBe(shared ? 11 : undefined);
    expect(result === original).toBe(!shared);
  },
);

it.each(["same", "different fixed arg", "different producer arity", "poll"] as const)(
  "joins separate producer CALL lanes only with the same complete pack (%s)", variant => {
    const packet = (right: boolean) => [
      abc(Opcode.GETGLOBAL, 1), 0, ad(Opcode.LOADK, 2, 1),
      abc(Opcode.MOVE, 3, right && variant === "different fixed arg" ? 6 : 4),
      abc(Opcode.MOVE, 4, 5), ad(Opcode.LOADN, 5, 1),
      abc(Opcode.CALL, 4, 2, right && variant === "different producer arity" ? 2 : 0),
    ];
    const { module } = decode(proto({
      numParams: 7, constants: strings("out", "marker"),
      instructions: [
        ad(Opcode.JUMPIF, 0, 8), ...packet(false), ad(Opcode.JUMP, 0, 8),
        ...packet(true), ad(variant === "poll" ? Opcode.JUMPBACK : Opcode.JUMP, 0, 0),
        abc(Opcode.CALL, 1, 0, 1), ret(),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!;
    const result = factorCompleteOpenArgumentEntries(p);
    const shared = variant === "same";
    expect(result.instructions.find(i => i.pc === 9)?.opcode).toBe(shared ? Opcode.JUMP : Opcode.GETGLOBAL);
    expect(result.instructions.find(i => i.pc === 9)?.jumpTarget).toBe(shared ? 1 : undefined);
    expect(result === p).toBe(!shared);
  },
);

it.each(["same lookup", "different lookup"] as const)(
  "uses an untouched FASTCALL landing as an open argument entry (%s)", variant => {
    const packet = (name: number) => [
      abc(Opcode.GETGLOBAL, 2), name, ad(Opcode.LOADK, 3, 1), abc(Opcode.GETVARARGS, 4),
    ];
    const { module } = decode(proto({
      numParams: 1, isVararg: true, constants: strings("select", "#", "other", "math", "abs"),
      instructions: [
        abc(Opcode.PREPVARARGS, 1), ad(Opcode.JUMPIFNOT, 0, 6), ...packet(0),
        ad(Opcode.JUMP, 0, 13), ret(),
        ad(Opcode.LOADN, 5, -3), abc(Opcode.FASTCALL1, 2, 5, 5),
        abc(Opcode.GETGLOBAL, 4), 3, abc(Opcode.GETTABLEKS, 4, 4), 4,
        abc(Opcode.MOVE, 5, 5), abc(Opcode.CALL, 4, 2, 2),
        ...packet(variant === "same lookup" ? 0 : 2), abc(Opcode.CALL, 2, 0, 0),
        abc(Opcode.RETURN, 2, 0),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!;
    const result = factorCompleteOpenArgumentEntries(p);
    const shared = variant === "same lookup";
    expect(result.instructions.find(i => i.pc === 2)?.jumpTarget).toBe(shared ? 16 : undefined);
    expect(result.instructions.find(i => i.pc === 9)?.jumpTarget).toBe(16);
    expect(result.instructions.find(i => i.pc === 16)?.opcode).toBe(Opcode.GETGLOBAL);
  },
);

it.each(["same producer","fixed results","interrupted edge"] as const)(
  "keeps two nested call result lists open through distinct argument setup (%s)", variant => {
    const fixture=proto({numParams:3, maxStackSize:7,instructions:[
      abc(Opcode.MOVE,3,1),                                         // producer
      ad(Opcode.JUMPIFNOT,0,3),                                     // 1 -> 5
      ad(Opcode.LOADN,4,0),                                         // producer may return nothing
      abc(Opcode.CALL,3,2,0),
      ad(variant==="interrupted edge"?Opcode.JUMPBACK:Opcode.JUMP,0,2), // 4 -> 7
      ad(Opcode.LOADN,4,2),                                         // producer may return nil, 2
      abc(Opcode.CALL,3,2,variant==="fixed results"?2:0),
      abc(Opcode.CALL,2,0,0),
      abc(Opcode.RETURN,2,0),
    ]});
    const {module}=decode(fixture);
    const before=module.prototypes[module.mainProtoId]!;
    const after=factorOpenArgumentEntries(before);
    if(variant!=="same producer"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===3)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:6});
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)return;
    const src=sourceOf(proto({children:[fixture],instructions:[
      ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2),
    ]}));
    const dir=mkdtempSync(join(tmpdir(),"luvex-paired-open-"));
    try{
      const file=join(dir,"open.luau");
      writeFileSync(file,`local run=assert(loadstring(${JSON.stringify(src)}))()
local function producer(n)
  print("prods",n)
  if n>0 then return nil,n end
end
local function consumer(...) return select("#",...),... end
print(run(true,producer,consumer))
print(run(false,producer,consumer))
`);
      expect(execFileSync(vm,[file],{encoding:"utf8",timeout:5000})).toBe("prods\t0\n0\nprods\t2\n2\tnil\t2\n");
    }finally{rmSync(dir,{recursive:true,force:true});}
  },
);

it.each(["open suffix","fixed suffix"] as const)(
  "retains static keys and select side effects around a %s", variant=>{
    const open=variant==="open suffix";
    const body=proto({numParams:1,numUpvalues:1,isVararg:true,maxStackSize:10,
      constants:strings("#","n"),instructions:[
        abc(Opcode.PREPVARARGS,1),abc(Opcode.NEWTABLE,2,1),0,
        abc(Opcode.MOVE,9,2),ad(Opcode.JUMPIFNOT,9,1),ad(Opcode.LOADK,8,0),
        ad(Opcode.JUMPIFNOT,9,2),abc(Opcode.MOVE,5,8),ad(Opcode.JUMP,0,1),ad(Opcode.LOADK,5,0),
        abc(Opcode.FASTCALL1,57,5,2),abc(Opcode.GETUPVAL,4,0),
        abc(Opcode.GETVARARGS,6,0),abc(Opcode.CALL,4,0,2),
        abc(Opcode.SETTABLEKS,4,2),1,
        abc(Opcode.GETVARARGS,3,open?0:2),abc(Opcode.SETLIST,2,3,open?0:2),1,
        abc(Opcode.RETURN,2,2),
      ]});
    const factory=proto({numParams:1,children:[body],instructions:[
      ad(Opcode.NEWCLOSURE,1,0),abc(Opcode.CAPTURE,CaptureType.VAL,0),abc(Opcode.RETURN,1,2),
    ]});
    const source=sourceOf(proto({children:[factory],instructions:[
      ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2),
    ]}));
    if(open)expect(source).toMatch(/(?:\[["']n["']\]|n) = .*\.\.\.\s*\}/);
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)return;
    const dir=mkdtempSync(join(tmpdir(),"luvex-static-open-record-"));
    try {
      const file=join(dir,"probe.luau");
      writeFileSync(file,`local make=assert(loadstring(${JSON.stringify(source)}))()
local calls=0
local run=make(function(k,...) calls+=1; print("count",k);return select(k,...) end)
for _, flag in {true,false} do
  local a=run(flag, false,nil,7,nil)
  print(a.n,a[1],a[2],a[3],a[4],calls)
end`);
      const tail=open?"7":"nil";
      expect(execFileSync(vm,[file],{encoding:"utf8",timeout:6000})).toBe(
        `count\t#\n4\tfalse\tnil\t${tail}\tnil\t1\ncount\t#\n4\tfalse\tnil\t${tail}\tnil\t2\n`,
      );
    } finally {rmSync(dir,{recursive:true,force:true});}
  },
);

it.each(["open dispatch","fixed dispatch"] as const)(
  "keeps a keyed record after two distinct select packets join by jump (%s)",variant=>{
    const open=variant==="open dispatch";
    const body=proto({numParams:1,numUpvalues:1,isVararg:true,maxStackSize:9,
      constants:strings("yes","no","n"),instructions:[
        abc(Opcode.PREPVARARGS,1),abc(Opcode.NEWTABLE,2,1),0,
        ad(Opcode.JUMPIFNOT,0,7), // 3 -> 11
        ad(Opcode.LOADK,5,0),
        abc(Opcode.FASTCALL1,57,5,2),abc(Opcode.GETUPVAL,4,0),
        abc(Opcode.GETVARARGS,6,0),abc(Opcode.CALL,4,0,2),
        abc(Opcode.NOP),ad(Opcode.JUMP,0,6), // 10 -> 17
        ad(Opcode.LOADK,5,1),
        abc(Opcode.FASTCALL1,57,5,2),abc(Opcode.GETUPVAL,4,0),
        abc(Opcode.GETVARARGS,6,0),abc(Opcode.CALL,4,0,2),abc(Opcode.NOP),
        abc(Opcode.SETTABLEKS,4,2),2,
        abc(Opcode.GETVARARGS,3,open?0:2),abc(Opcode.SETLIST,2,3,open?0:2),1,
        abc(Opcode.RETURN,2,2),
      ]});
    const factory=proto({numParams:1,children:[body],instructions:[
      ad(Opcode.NEWCLOSURE,1,0),abc(Opcode.CAPTURE,CaptureType.VAL,0),abc(Opcode.RETURN,1,2),
    ]});
    const source=sourceOf(proto({children:[factory],instructions:[
      ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2),
    ]}));
    if(open)expect(source).toMatch(/(?:\[["']n["']\]|n) = .*\.\.\.\s*\}/);
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)return;
    const dir=mkdtempSync(join(tmpdir(),"luvex-dispatched-record-"));
    try{
      const file=join(dir,"probe.luau");
      writeFileSync(file,`local make=assert(loadstring(${JSON.stringify(source)}))()
local calls=0
local run=make(function(k,...) calls+=1; print(k); return select("#",...) end)
for _, flag in {true,false} do
  local a=run(flag, false,nil,7,nil)
  print(a.n,a[1],a[2],a[3],a[4],calls)
end`);
      const tail=open?"7":"nil";
      expect(execFileSync(vm,[file],{encoding:"utf8",timeout:6000})).toBe(
        `yes\n4\tfalse\tnil\t${tail}\tnil\t1\nno\n4\tfalse\tnil\t${tail}\tnil\t2\n`,
      );
    } finally {rmSync(dir,{recursive:true,force:true});}
  },
);
