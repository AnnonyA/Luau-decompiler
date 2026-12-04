import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {buildControlFlowGraph} from "../src/cfg/ControlFlowGraph.ts";
import {computeDominators} from "../src/cfg/Dominators.ts";
import {buildSsa} from "../src/ssa/SsaBuilder.ts";
import {decompile} from "../src/decompile.js";
import {abc,ad,compile,decode,Opcode,proto} from "./helpers.ts";

const run=proto({numParams:3,maxStackSize:7,instructions:[
  abc(Opcode.MOVE,3,1),ad(Opcode.JUMPIFNOT,0,3), // 5
  ad(Opcode.LOADN,4,11),ad(Opcode.LOADN,6,111),ad(Opcode.JUMP,0,2), // join 7
  ad(Opcode.LOADN,4,22),ad(Opcode.LOADN,6,222),
  abc(Opcode.MOVE,5,2),abc(Opcode.CALL,5,1,0),abc(Opcode.CALL,3,0,1),
  abc(Opcode.RETURN,0,1),
]});

it("keeps a fixed prefix live across its join without treating a stale tail slot as live",()=>{
  const p=decode(run).module.prototypes[0]!;
  const g=buildControlFlowGraph(p),s=buildSsa(g,computeDominators(g));
  const join=g.blockOfPc.get(7)!;
  const prefix=s.phis.get(join)?.find(phi=>phi.register===4);
  expect(prefix?.operands).toHaveLength(2);
  expect(s.useAt.get(`${join}:9:4`)).toBe(prefix?.value);
  expect(s.useAt.has(`${join}:9:5`)).toBe(true);
  expect(s.useAt.has(`${join}:9:6`)).toBe(false);
  expect(s.phis.get(join)?.some(phi=>phi.register===6)).toBe(false);
});

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("passes the correct joined scalar and retains the open values with nil holes",()=>{
  const q=decompile(compile(proto({children:[run],instructions:[
    ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2),
  ]})),{opcodeEncoding:"official"});
  if(!q.ok)throw Error(q.error);
  expect(q.validation).toEqual([]);
  const dir=mkdtempSync(join(tmpdir(),"luvex-open-call-prefix-"));
  try{
    const path=join(dir,"run.luau");
    writeFileSync(path,`local run=(function()\n${q.source}\nend)()
local function emit(...) print(select("#",...),...) end
for _, flag in {true,false} do
    local calls=0
    run(flag,emit,function() calls+=1; return nil,33,nil,55 end)
    print(calls)
end
`);
    expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!,[path],{encoding:"utf8",timeout:6000})).toBe(
      "5\t11\tnil\t33\tnil\t55\n1\n5\t22\tnil\t33\tnil\t55\n1\n");
  }finally{rmSync(dir,{recursive:true,force:true});}
});

const openReturn=proto({numParams:2,maxStackSize:5,instructions:[
  ad(Opcode.JUMPIFNOT,0,2),
  ad(Opcode.LOADN,2,11),ad(Opcode.JUMP,0,1),
  ad(Opcode.LOADN,2,22),abc(Opcode.MOVE,3,1),
  abc(Opcode.CALL,3,1,0),abc(Opcode.RETURN,2,0),
]});
const openSetList=proto({numParams:2,maxStackSize:6,instructions:[
  abc(Opcode.NEWTABLE,2),0,
  ad(Opcode.JUMPIFNOT,0,2),
  ad(Opcode.LOADN,3,11),ad(Opcode.JUMP,0,1),
  ad(Opcode.LOADN,3,22),abc(Opcode.MOVE,4,1),
  abc(Opcode.CALL,4,1,0),abc(Opcode.SETLIST,2,3,0),1,
  abc(Opcode.RETURN,2,2),
]});

it.each([[openReturn,4,6,2,3],[openSetList,6,8,3,4]] as const)(
  "keeps the SSA fixed prefix for an open return or list append", (input,joinPc,consumePc,scalar,tail)=>{
    const p=decode(input).module.prototypes[0]!;
    const g=buildControlFlowGraph(p), s=buildSsa(g,computeDominators(g));
    const join=g.blockOfPc.get(joinPc)!, consumer=g.blockOfPc.get(consumePc)!;
    const phi=s.phis.get(join)?.find(item=>item.register===scalar);
    expect(phi?.operands).toHaveLength(2);
    expect(s.useAt.get(`${consumer}:${consumePc}:${scalar}`)).toBe(phi?.value);
    expect(s.useAt.has(`${consumer}:${consumePc}:${tail}`)).toBe(true);
    expect(s.useAt.has(`${consumer}:${consumePc}:${tail+1}`)).toBe(false);
  });

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)(
 "retains the same scalar and open slots in a returned pack and a list",()=>{
  const q=decompile(compile(proto({children:[openReturn,openSetList],instructions:[
    ad(Opcode.NEWCLOSURE,0,0),ad(Opcode.NEWCLOSURE,1,1),abc(Opcode.RETURN,0,3),
  ]})),{opcodeEncoding:"official"});
  if(!q.ok)throw Error(q.error);
  expect(q.validation).toEqual([]);
  const dir=mkdtempSync(join(tmpdir(),"luvex-open-return-prefix-"));
  try{
    const path=join(dir,"run.luau");
    writeFileSync(path,`local ret,append=(function()\n${q.source}\nend)()
local function tail() return nil,33,nil,55 end
for _, flag in {true,false} do
    print(ret(flag,tail))
    local t=append(flag,tail)
    print(t[1],t[2],t[3],t[4],t[5])
end
`);
    expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!,[path],{encoding:"utf8",timeout:6000})).toBe(
      ("11\tnil\t33\tnil\t55\n").repeat(2)+("22\tnil\t33\tnil\t55\n").repeat(2));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
