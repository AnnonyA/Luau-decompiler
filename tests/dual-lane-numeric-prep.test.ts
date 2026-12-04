import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {buildControlFlowGraph} from "../src/cfg/ControlFlowGraph.ts";
import {computeDominators} from "../src/cfg/Dominators.ts";
import {findNaturalLoops} from "../src/cfg/NaturalLoops.ts";
import {linkDualLaneNumericPrep} from "../src/decode/DualLaneNumericPrep.ts";
import {abc,ad,decode,Opcode,proto,sourceOf} from "./helpers.ts";

const sample=(escape=false)=>proto({
  numParams:3,maxStackSize:9,instructions:[
    abc(Opcode.MOVE,3,0,0),ad(Opcode.LOADN,4,1),ad(Opcode.LOADN,5,1),
    ad(Opcode.FORNPREP,3,10),            // zero trips -> 14
    abc(Opcode.MOVE,7,1,0),              // first iteration callback
    ad(Opcode.JUMP,0,escape?8:2),        // normal -> 8; alternate skips latch
    abc(Opcode.MOVE,7,2,0),              // subsequent iteration callback
    abc(Opcode.NOP,0,0,0),
    abc(Opcode.MOVE,8,5,0),
    abc(Opcode.CALL,7,2,1),
    ad(Opcode.FORNLOOP,3,-5),            // repeated entry -> 6
    ad(Opcode.LOADN,7,1),
    abc(Opcode.LOADNIL,8,0,0),
    abc(Opcode.RETURN,7,3,0),
    ad(Opcode.LOADN,7,0),
    abc(Opcode.LOADNIL,8,0,0),
    abc(Opcode.RETURN,7,3,0),
  ],
});

it("preserves distinct first/later effects, zero trip, and nil return arity",()=>{
  const p=decode(sample()).module.prototypes[0]!;
  const linked=linkDualLaneNumericPrep(p);
  expect(linked).not.toBe(p);
  const cfg=buildControlFlowGraph(linked);
  const loop=findNaturalLoops(cfg,computeDominators(cfg)).find(l=>l.kind==="numeric-for");
  expect(loop?.backEdges).toHaveLength(1);
  for(const insn of p.instructions)if(insn.opcode===Opcode.CALL || insn.opcode===Opcode.RETURN)
    expect(linked.instructions.find(i=>i.originalPc===insn.pc)?.rawWord).toBe(insn.rawWord);
  const source=sourceOf(proto({children:[sample()],instructions:[
    ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2,0),
  ]}));
  expect(source).toMatch(/for .+ = 1,/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const d=mkdtempSync(join(tmpdir(),"luvex-dual-numeric-"));
  try{
    const path=join(d,"run.luau");
    writeFileSync(path,`local run = (function()\n${source}\nend)()\n`+
      'local function check(n)\n'+
      '  local trace={}\n'+
      '  local function cold(i) trace[#trace+1] = "first:"..i end\n'+
      '  local function hot(i) trace[#trace+1] = "later:"..i end\n'+
      '  local result=table.pack(run(n,cold,hot))\n'+
      '  print(n,table.concat(trace,","),result.n,result[1],result[2])\n'+
       'end\ncheck(0)\ncheck(1)\ncheck(3)\n'+
      'local sentinel = {}\n'+
      'local seen = 0\n'+
      'local ok, err = pcall(run,3,function(i) error(sentinel) end,function(i) seen += 1 end)\n'+
      'print(ok,err == sentinel,seen)\n');
    const out=execFileSync(vm,[path],{encoding:"utf8",timeout:5000});
    expect(out).toBe("0\t\t2\t0\tnil\n1\tfirst:1\t2\t1\tnil\n3\tfirst:1,later:2,later:3\t2\t1\tnil\nfalse\ttrue\t0\n");
  }finally{rmSync(d,{force:true,recursive:true});}
});

it("does not redirect a lane whose first trip bypasses the native step",()=>{
  const p=decode(sample(true)).module.prototypes[0]!;
  expect(linkDualLaneNumericPrep(p)).toBe(p);
});
