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

it("does not extend a native open pack when restarting the next iteration",()=>{
  const child=proto({numParams:5,maxStackSize:11,instructions:[
    abc(Opcode.MOVE,5,0,0),ad(Opcode.LOADN,6,1),ad(Opcode.LOADN,7,1),
    ad(Opcode.FORNPREP,5,12),
    abc(Opcode.MOVE,8,1,0),ad(Opcode.JUMP,0,2),
    abc(Opcode.MOVE,8,2,0),abc(Opcode.NOP,0,0,0),
    abc(Opcode.MOVE,9,7,0),abc(Opcode.CALL,8,2,1),
    abc(Opcode.MOVE,8,3,0),abc(Opcode.MOVE,9,4,0),abc(Opcode.MOVE,10,7,0),
    abc(Opcode.CALL,9,2,0),abc(Opcode.CALL,8,0,1),
    ad(Opcode.FORNLOOP,5,-10),
    abc(Opcode.RETURN,0,1,0),
  ]});
  const orig=decode(child).module.prototypes[0]!, linked=linkDualLaneNumericPrep(orig);
  expect(linked).not.toBe(orig);
  const latch=linked.instructions.findIndex(i=>i.opcode===Opcode.FORNLOOP);
  expect(linked.instructions[latch-1]).toMatchObject({opcode:Opcode.LOADB,a:11,b:0});
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const source=sourceOf(proto({children:[child],instructions:[
    ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2,0),
  ]}));
  const d=mkdtempSync(join(tmpdir(),"luvex-open-lane-"));
  try{
    const path=join(d,"case.luau");
    writeFileSync(path,`local run=(function()\n${source}\nend)()\n`+
      'run(3,function(i) print("cold",i) end,function(i) print("hot",i) end,\n'+
      'function(...) print(select("#",...),...) end,function(i) return i,nil,i*10 end)\n');
    expect(execFileSync(vm,[path],{encoding:"utf8",timeout:5000})).toBe(
      "cold\t1\n3\t1\tnil\t10\nhot\t2\n3\t2\tnil\t20\nhot\t3\n3\t3\tnil\t30\n");
  }finally{rmSync(d,{force:true,recursive:true});}
});

const openLaneWithEarlyReturn=(openLatch=false)=>proto({
  numParams:5,maxStackSize:11,instructions:[
    abc(Opcode.MOVE,5,0,0),ad(Opcode.LOADN,6,1),ad(Opcode.LOADN,7,1),
    ad(Opcode.FORNPREP,5,19),             // no iterations -> 23
    abc(Opcode.MOVE,8,1,0),ad(Opcode.JUMP,0,2),
    abc(Opcode.MOVE,8,2,0),abc(Opcode.NOP,0,0,0),
    abc(Opcode.MOVE,9,7,0),abc(Opcode.CALL,8,2,2),
    ad(Opcode.JUMPIF,8,8),              // callback requested early return -> 19
    abc(Opcode.MOVE,8,3,0),abc(Opcode.MOVE,9,4,0),abc(Opcode.MOVE,10,7,0),
    abc(Opcode.CALL,9,2,0),abc(Opcode.CALL,8,0,openLatch?0:1),
    ad(Opcode.FORNLOOP,5,-11),          // later iterations -> 6
    ad(Opcode.LOADN,8,1),ad(Opcode.JUMP,0,5),
    abc(Opcode.MOVE,8,7,0),abc(Opcode.LOADNIL,9,0,0),abc(Opcode.RETURN,8,3,0),
    abc(Opcode.NOP,0,0,0),
    ad(Opcode.LOADN,8,0),abc(Opcode.RETURN,8,2,0),
  ],
});

it("keeps closed fixed early returns separate from open calls and both loop exits",()=>{
  const child=openLaneWithEarlyReturn(), input=decode(child).module.prototypes[0]!;
  expect(linkDualLaneNumericPrep(input)).not.toBe(input);
  const inputWithOpenLatch=decode(openLaneWithEarlyReturn(true)).module.prototypes[0]!;
  expect(linkDualLaneNumericPrep(inputWithOpenLatch)).toBe(inputWithOpenLatch);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const source=sourceOf(proto({children:[child],instructions:[
    ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2,0),
  ]}));
  const d=mkdtempSync(join(tmpdir(),"luvex-open-terminal-"));
  try{
    const path=join(d,"case.luau");
    writeFileSync(path,`local run=(function()\n${source}\nend)()
local function check(n, stop)
  local function cold(i) print("cold",i); return stop == i end
  local function hot(i) print("hot",i); return stop == i end
  local function consume(...) print(select("#", ...), ...) end
  local function produce(i) return i,nil,-i end
  local r=table.pack(run(n,cold,hot,consume,produce))
  print("returned",r.n,r[1],r[2])
end
check(0,0)
check(3,1)
check(3,2)
check(2,0)
`);
    expect(execFileSync(vm,[path],{encoding:"utf8",timeout:5000})).toBe(
      "returned\t1\t0\tnil\ncold\t1\nreturned\t2\t1\tnil\n"+
      "cold\t1\n3\t1\tnil\t-1\nhot\t2\nreturned\t2\t2\tnil\n"+
      "cold\t1\n3\t1\tnil\t-1\nhot\t2\n3\t2\tnil\t-2\nreturned\t1\t1\tnil\n");
  }finally{rmSync(d,{force:true,recursive:true});}
});

const withDebugBinding=(split=false)=>proto({
  maxStackSize:4,
  locals:[{name:"sum",register:3,startPc:4,endPc:split?11:13}],
  instructions:[
    ad(Opcode.LOADN,0,3),ad(Opcode.LOADN,1,1),ad(Opcode.LOADN,2,1),ad(Opcode.LOADN,3,0),
    ad(Opcode.FORNPREP,0,3),abc(Opcode.ADD,3,3,2),ad(Opcode.JUMP,0,2),abc(Opcode.RETURN,3,2,0),
    abc(Opcode.RETURN,3,2,0),ad(Opcode.FORNLOOP,0,1),ad(Opcode.JUMP,0,-3),
    abc(Opcode.ADD,3,3,2),ad(Opcode.JUMP,0,-4),
  ],
});

it("relocates a trusted debug interval only when it covers both native lanes",()=>{
  const child=withDebugBinding(), input=decode(child).module.prototypes[0]!;
  const linked=linkDualLaneNumericPrep(input);
  expect(linked).not.toBe(input);
  expect(linked.locals[0]).toMatchObject({
    name:"sum",register:3,startPc:input.locals[0]!.startPc,endPc:linked.code.length,
  });
  const split=decode(withDebugBinding(true)).module.prototypes[0]!;
  expect(linkDualLaneNumericPrep(split)).toBe(split);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const source=sourceOf(proto({children:[child],instructions:[
    ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2,0),
  ]}));
  const dir=mkdtempSync(join(tmpdir(),"luvex-numeric-debug-"));
  try{
    const path=join(dir,"case.luau");
    writeFileSync(path,`local run=(function()\n${source}\nend)()\nprint(run())\n`);
    expect(execFileSync(vm,[path],{encoding:"utf8",timeout:5000})).toBe("6\n");
  }finally{rmSync(dir,{recursive:true,force:true});}
});
it("retains a body break to the common exit without skipping the initial selector",()=>{
  const child=proto({numParams:3,maxStackSize:8,instructions:[
    abc(Opcode.MOVE,3,1,0),ad(Opcode.LOADN,4,1),ad(Opcode.LOADN,5,1),ad(Opcode.LOADN,6,0),
    ad(Opcode.FORNPREP,3,4),ad(Opcode.JUMPIF,0,4),
    abc(Opcode.ADD,6,6,5),ad(Opcode.JUMP,0,0),
    ad(Opcode.FORNLOOP,3,1),abc(Opcode.RETURN,6,2,0),
    abc(Opcode.ADD,6,6,5),ad(Opcode.JUMPIF,2,1),
    ad(Opcode.JUMP,0,-5),ad(Opcode.JUMP,0,-5),
  ]});
  const input=decode(child).module.prototypes[0]!;
  expect(linkDualLaneNumericPrep(input)).not.toBe(input);
  const rebuilt=sourceOf(proto({children:[child],instructions:[
    ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2,0),
  ]}));
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const d=mkdtempSync(join(tmpdir(),"luvex-numeric-break-"));
  try{
    const path=join(d,"case.luau");
    writeFileSync(path,`local run=(function()\n${rebuilt}\nend)()
for _,firstHot in {false,true} do
  for _,earlyExit in {false,true} do
    print(firstHot,earlyExit,run(firstHot,0,earlyExit),run(firstHot,4,earlyExit))
  end
end
`);
    expect(execFileSync(vm,[path],{encoding:"utf8",timeout:5000})).toBe(
      "false\tfalse\t0\t10\nfalse\ttrue\t0\t3\ntrue\tfalse\t0\t10\ntrue\ttrue\t0\t1\n");
  }finally{rmSync(d,{force:true,recursive:true});}
});
